"use strict";
const $ = id => document.getElementById(id);
const i18n = globalThis.I18N;
const tr = (key, vars) => i18n ? i18n.t(key, vars) : key;
const uiLang = () => i18n ? i18n.getLang() : "zh-Hant";
const terminal = new Set(["completed", "cancelled", "failed", "interrupted"]);
const statusKeys = ["uploading", "queued", "validating", "loading_model", "decoding", "transcribing", "cancelling", "completed", "cancelled", "failed", "interrupted"];
function statusLabel(status) { return statusKeys.includes(status) ? tr(`status.${status}`) : status; }
function execLabel(state) { return state && ["pause_requested", "paused", "resume_requested"].includes(state) ? tr(`exec.${state}`) : ""; }
let csrf = "", selected = null, active = null, stream = null, xhr = null;
let pendingRows = new Map();
let rows = [], lastId = 0, generation = 0, modelsReady = false, historyOffset = 0;
let modelsList = [], lastMaxDurationSec = null, lastHistoryResult = null;
let activePollPending = false;
let submitting = false;
// 伺服器端的排隊狀態：等待中的任務 ID 與目前執行中的任務（供「誰在用、還要多久」提示）。
let queueIds = [], runningJob = null, shared = false;
const nicknameKey = "local-transcript.nickname", lastJobKey = "local-transcript.last-job";
function stored(key,value){ try{ if(value===undefined)return localStorage.getItem(key)||""; localStorage.setItem(key,value); }catch{ /* 儲存受阻時不記住。 */ } return ""; }
function nickname(){ return shared?String($("nickname").value||"").trim().slice(0,40):""; }
function live(meta=selected){ return !!meta&&!terminal.has(meta.status); }
function serverBusy(){ return !!active||queueIds.length>0||live(); }
let controlPending = false;
let editor = null;
const workspaceStorageKey = "local-transcript.workspace-cleared";
let workspaceCleared = false;
try { workspaceCleared = sessionStorage.getItem(workspaceStorageKey) === "1"; } catch { /* 僅保留本次頁面的狀態。 */ }
const emptyMark = $("transcript").querySelector?.(".empty-mark")?.cloneNode(true);
// 錯誤與警告用 role="alert" 的 #message；成功等一般回饋用 role="status" 的 #info，互相清除。
let lastInfo = "";
function message(text="") { $("message").textContent = text; if (text) { $("info").textContent = ""; lastInfo = ""; } }
function inform(text="") {
  let out = text;
  if (out) {
    $("message").textContent = "";
    if (out === lastInfo) out += "\u00A0";
  }
  lastInfo = out;
  $("info").textContent = out;
}
// 中文輸入法選字時按的 Enter／Esc 屬於組字，不能當成指令。
function composing(event){ return event.isComposing||event.keyCode===229; }
const nativeFit = typeof CSS!=="undefined"&&!!CSS.supports?.("field-sizing","content");
function scrollBehavior(){ return typeof window!=="undefined"&&typeof window.matchMedia==="function"&&window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"; }
function yieldToMain(){
  if(typeof window!=="undefined"&&window.scheduler&&typeof window.scheduler.yield==="function")return window.scheduler.yield();
  return new Promise(resolve=>setTimeout(resolve,0));
}
let confirmQueue = Promise.resolve(true);
function confirmAction({title=tr("confirm.defaultTitle"), body, confirmText=tr("confirm.ok"), cancelText=tr("confirm.cancel"), danger=false}){
  const dialog=$("confirmDialog");
  if(!dialog||typeof dialog.showModal!=="function"){
    return Promise.resolve(typeof confirm==="function"?confirm(body):false);
  }
  const run=()=>new Promise(resolve=>{
    $("confirmTitle").textContent=title;
    $("confirmBody").textContent=body;
    $("confirmOk").textContent=confirmText;
    $("confirmCancel").textContent=cancelText;
    setClass($("confirmOk"),"danger",danger);
    dialog.returnValue="";
    dialog.addEventListener("close",()=>{const ok=dialog.returnValue==="confirm";dialog.returnValue="";resolve(ok);},{once:true});
    dialog.showModal();
  });
  const next=confirmQueue.then(run,run);
  confirmQueue=next.catch(()=>{});
  return next;
}
// 家用區網走 HTTP 時不是安全環境，navigator.clipboard 不可用；改用暫存欄位複製純文字。
async function copyText(text){
  try{ await navigator.clipboard.writeText(text); return true; }catch{ /* 改用下方備援。 */ }
  try{
    const field=document.createElement("textarea");field.value=text;field.readOnly=true;
    if(field.style)Object.assign(field.style,{position:"fixed",opacity:"0"});
    const focused=document.activeElement;
    document.body.append(field);field.select();
    const ok=document.execCommand("copy");field.remove();focused?.focus?.({preventScroll:true});
    return ok;
  }catch{ return false; }
}
// 測試環境的假節點沒有 classList，統一以 className 字串切換。
function setClass(node,name,on){ if(!node)return; const list=String(node.className||"").split(/\s+/).filter(c=>c&&c!==name); if(on)list.push(name); node.className=list.join(" "); }
function chip(text,kind=""){ const node=document.createElement("span");node.className=`chip${kind?" "+kind:""}`;node.textContent=text;return node; }
function time(seconds) { if(!Number.isFinite(seconds)||seconds<0)return tr("time.unknown"); const n=Math.round(seconds);return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(x=>String(x).padStart(2,"0")).join(":"); }
async function api(path, options={}) {
  const response = await fetch(path,{...options,headers:{"X-CSRF-Token":csrf,...options.headers}});
  // 區網登入逾期或改密碼後，回到登入頁。
  if(response.status===401&&typeof location!=="undefined")location.href="/login";
  if(!response.ok){
    let error;
    try{error=await response.json();}catch{error={code:"internal_error",message:tr("msg.serviceError")};}
    throw new Error(i18n ? i18n.errorText(error.code, error.message) : error.message);
  }
  return response.status===204?null:response.json();
}
const continuable = new Set(["cancelled", "failed", "interrupted"]);
function canContinue(){ return !!selected&&continuable.has(selected.status)&&selected.segment_count>0&&!submitting&&!xhr&&!editor?.inserting&&!(selected.duration_sec&&selected.last_position_sec>=selected.duration_sec-0.5); }
function runStart(meta){ return !terminal.has(meta.status)&&meta.continuations?.length?meta.continuations[meta.continuations.length-1].from_sec:0; }
function canClearWorkspace(){ return !!selected&&terminal.has(selected.status)&&!submitting&&!xhr&&!editor?.dirty.size&&!editor?.saving&&!editor?.inserting; }
function updateButtons(){
  // 只有本頁正在送出或上傳時鎖定；別人的任務執行中仍可送出，會自動排隊。
  const locked=submitting||!!xhr;
  $("start").disabled=locked||!modelsReady;
  $("startLabel").textContent=locked?tr("btn.uploading"):!modelsReady?tr("btn.noModels"):serverBusy()?tr("btn.queue"):tr("btn.start");
  $("formFields").disabled=locked;$("file").disabled=locked;
  setClass($("setupPanel"),"busy",locked);
  $("cancel").disabled=!live()||selected.status==="cancelling";
  const state=selected?.execution_state||"running";
  const pending=state==="pause_requested"||state==="resume_requested";
  $("pauseResume").disabled=controlPending||!selected||selected.status!=="transcribing"||pending;
  $("pauseResume").textContent=state==="paused"?tr("btn.resume"):state==="pause_requested"?tr("btn.pausing"):state==="resume_requested"?tr("btn.resuming"):tr("btn.pause");
  // 一般轉錄中不常駐說明，改放在按鈕提示；只有需要使用者注意的狀態才顯示。
  $("pauseResume").title=selected?.status==="transcribing"?tr("pause.titleActive"):tr("pause.titleInactive");
  $("pauseHint").textContent=!selected?"":selected.status==="transcribing"?state==="paused"?tr("pause.pausedHint"):pending?(selected.control_wait_sec>=15?tr("pause.waitingLong"):tr("pause.waiting")):"":continuable.has(selected.status)&&selected.segment_count?tr("pause.continueHint"):"";
  $("continueJob").disabled=!canContinue();
  $("continueJob").hidden=!selected||!continuable.has(selected.status)||!selected.segment_count;
  $("clearWorkspace").disabled=!canClearWorkspace();
  const hint=submitting||xhr?tr("clear.hintBusy"):!selected?tr("clear.hintEmpty"):!terminal.has(selected.status)?tr("clear.hintRunning"):tr("clear.hintReady");
  $("clearWorkspace").title=hint;$("clearWorkspaceHint").textContent=hint;
  updateExportState();updateQueueHint();
}
function etaSec(meta){
  const elapsed=meta.active_elapsed_sec??meta.elapsed_sec,done=meta.last_position_sec-runStart(meta);
  const running=!meta.execution_state||meta.execution_state==="running";
  return meta.status==="transcribing"&&running&&done>=60&&elapsed>=10&&meta.duration_sec?Math.max(0,elapsed*(meta.duration_sec-meta.last_position_sec)/done):null;
}
function updateQueueHint(){
  const run=runningJob;
  if(!run||submitting||xhr){$("queueHint").hidden=true;return;}
  const who=run.request.submitted_by?tr("queue.ownerPrefix",{who:run.request.submitted_by}):"";
  const left=etaSec(run);
  const waiting=queueIds.length;
  $("queueHint").textContent=tr("queue.hint",{
    owner:who,
    name:run.request.title||run.request.source_name,
    left:left!==null?tr("queue.etaMinutes",{min:Math.max(1,Math.ceil(left/60))}):"",
    waiting:waiting?tr("queue.waitingCount",{count:waiting}):"",
  });
  $("queueHint").hidden=false;
}
// 未完成時下載只是部分結果，主按鈕降級並註明截止位置，避免誤以為是完整稿。
function updateExportState(){
  const complete=selected?.status==="completed";
  document.querySelectorAll("[data-format]").forEach(button=>{if(button.dataset.format==="md")button.className=complete||!selected?"":"secondary";});
  $("exportNote").textContent=!selected||complete?tr("export.noteDefault"):selected.status==="queued"?tr("export.noteQueued"):!terminal.has(selected.status)?tr("export.noteRunning",{pos:time(selected.last_position_sec)}):tr("export.notePartial");
}
function rememberWorkspaceCleared(value){
  workspaceCleared=value;
  try { if(value)sessionStorage.setItem(workspaceStorageKey,"1");else sessionStorage.removeItem(workspaceStorageKey); } catch { /* 儲存受阻仍可清除目前畫面。 */ }
}
// 非 null 表示工作區正顯示空白狀態；載入任務期間為 null，切換語言時不可蓋掉。
let idleState={cleared:false,deleted:false};
function renderIdle(){
  if(!idleState)return;
  const {cleared,deleted}=idleState;
  $("jobTitle").textContent=tr("workspace.title");
  $("status").textContent=cleared?tr("status.cleared"):deleted?tr("status.deleted"):tr("status.idle");
  $("timing").textContent=tr("timing.idle");
  document.title=tr("page.title");
  const box=document.createElement("div");box.className="empty";
  if(emptyMark)box.append(emptyMark.cloneNode(true));
  const title=document.createElement("h3");title.textContent=cleared?tr("empty.clearedTitle"):deleted?tr("empty.deletedTitle"):tr("empty.idleTitle");
  const detail=document.createElement("p");detail.textContent=cleared?tr("empty.clearedBody"):deleted?tr("empty.deletedBody"):tr("empty.idleBody");
  box.append(title,detail);$("transcript").replaceChildren(box);
}
function resetWorkspace({cleared=false,deleted=false}={}){
  ++generation;
  if(stream){stream.close();stream=null;}
  selected=null;rows=[];lastId=0;pendingRows.clear();
  editor=null;showSaveStatus();
  $("progress").value=0;
  $("runChips").replaceChildren();$("runDetails").hidden=true;
  message();inform();renderNotice(null);clearSearch();
  idleState={cleared,deleted};renderIdle();
  $("copy").disabled=true;
  document.querySelectorAll("[data-format]").forEach(button=>button.disabled=true);
  updateButtons();
}
function clearWorkspace(){
  if(!canClearWorkspace())return false;
  rememberWorkspaceCleared(true);
  resetWorkspace({cleared:true});
  $("transcript").focus?.();
  return true;
}
async function restoreWorkspace(ticket=generation){
  if(ticket!==generation)return;
  if(workspaceCleared){resetWorkspace({cleared:true});return;}
  // 優先開啟本瀏覽器最後送出的任務，避免家人打開時看到別人的逐字稿。
  const own=stored(lastJobKey);
  if(own){
    try{const meta=await api(`/api/jobs/${own}`);if(ticket===generation&&!workspaceCleared&&meta){await selectJob(own);return;}}
    catch{ /* 已刪除時改開最新一份。 */ }
    if(ticket!==generation||workspaceCleared)return;
  }
  // 家用區網時，沒送過任務的瀏覽器從空白開始，不自動打開別人的逐字稿。
  if(shared)return;
  try{
    const latest=await api("/api/jobs/latest");
    if(ticket===generation&&!workspaceCleared&&latest)await selectJob(latest.job_id);
  }catch(error){if(ticket===generation&&!workspaceCleared)throw error;}
}
function showMeta(meta){
  if(selected?.job_id===meta.job_id){
    if(terminal.has(selected.status)&&!terminal.has(meta.status))return;
    if(selected.status==="cancelling"&&meta.status!=="cancelling"&&!terminal.has(meta.status))return;
    if(!terminal.has(meta.status)){
      if((meta.control_seq??0)<(selected.control_seq??0))return;
      if((meta.control_seq??0)===(selected.control_seq??0)&&
        ((meta.execution_state==="pause_requested"&&selected.execution_state==="paused")||
         (meta.execution_state==="resume_requested"&&selected.execution_state==="running")))return;
    }
  }
  const finished=selected?.job_id===meta.job_id&&!terminal.has(selected.status)&&meta.status==="completed";
  selected=meta;idleState=null;
  if(terminal.has(meta.status)&&active===meta.job_id)active=null;
  $("jobTitle").textContent=meta.request.title||meta.request.source_name;
  const ratio=meta.duration_sec?Math.min(99,100*meta.last_position_sec/meta.duration_sec):null;
  const label=meta.status==="queued"&&meta.queue_position?tr("status.queuedPos",{pos:meta.queue_position}):(meta.status==="transcribing"&&execLabel(meta.execution_state))||statusLabel(meta.status);
  const percent=meta.status==="transcribing"&&ratio!==null?Math.floor(ratio):null;
  $("status").textContent=percent!==null?`${label} · ${percent}%`:label;
  const name=meta.request.title||meta.request.source_name;
  const baseTitle=tr("page.title");
  document.title=meta.status==="completed"?`✓ ${name} · ${baseTitle}`:percent!==null?`${percent}% ${name} · ${baseTitle}`:baseTitle;
  if(meta.status==="completed")$("progress").value=100;
  else if(meta.status==="transcribing"&&ratio!==null)$("progress").value=ratio;
  else if(terminal.has(meta.status)||meta.status==="queued")$("progress").value=ratio||0;
  else $("progress").removeAttribute("value");
  const activeElapsed=meta.active_elapsed_sec??meta.elapsed_sec;
  const running=!meta.execution_state||meta.execution_state==="running";
  const left=etaSec(meta);
  const eta=left!==null?tr("timing.etaApprox",{eta:time(left)}):running?tr("timing.etaCalculating"):tr("timing.etaPaused");
  $("timing").textContent=meta.status==="queued"?tr("timing.queued"):`${tr("timing.progress",{done:time(meta.last_position_sec),total:time(meta.duration_sec)})}${terminal.has(meta.status)?"":tr("timing.remaining",{eta})}`;
  $("timingDetail").textContent=tr("timing.detail",{
    scope:runStart(meta)?tr("timing.scopeRun"):tr("timing.scopeTotal"),
    elapsed:time(meta.elapsed_sec),
    active:time(activeElapsed),
    paused:time(meta.paused_sec??0),
  });
  const actual=meta.actual_device||(meta.request.device&&meta.request.device!=="cpu"?tr("run.pending"):"cpu");
  $("runInfo").textContent=tr("run.info",{
    chosen:meta.request.device||"cpu",
    actual,
    compute:meta.compute_type||"int8",
    gpu:meta.actual_device_index!=null?tr("run.infoGpu",{index:meta.actual_device_index}):"",
    model:meta.request.model?tr("run.infoModel",{model:meta.request.model}):"",
    fallback:meta.fallback_reason?tr("run.infoFallback",{reason:meta.fallback_reason}):"",
  });
  const waiting=meta.status==="queued"||meta.status==="uploading";
  $("runChips").replaceChildren(...(waiting?[]:[chip(`${actual==="cuda"?"GPU":actual.toUpperCase()} · ${meta.compute_type||"int8"}`)]),...(meta.fallback_reason?[chip(tr("run.fallbackChip"),"warn")]:[]),...(meta.request.submitted_by?[chip(tr("run.submittedBy",{who:meta.request.submitted_by}))]:[]));
  $("runDetails").hidden=false;
  if(meta.error)message(meta.error);else if(finished)inform(tr("msg.completed"));
  renderNotice(meta);
  mountCutChecks();
  document.querySelectorAll("[data-format]").forEach(b=>b.disabled=meta.status==="queued");
  $("copy").disabled=!editedRows().length;updateButtons();
}
function warningSummary(warnings,checks=[]){
  const byId=new Map(rows.map(row=>[row.segment_id,row]));
  const adjusted=[],forced=[],other=[];
  for(const code of warnings){
    const id=/^timestamp_adjusted@(\d+):/.exec(code),cut=/^boundary_forced@([\d.]+)/.exec(code);
    if(id)adjusted.push(Number(id[1]));
    else if(cut)forced.push(Number(cut[1]));
    else other.push(code.startsWith("source_duration_mismatch")?tr("warn.durationMismatch"):code);
  }
  const lines=[];
  const sep=tr("notice.listSep");
  if(adjusted.length){
    const excluded=adjusted.filter(id=>byId.get(id)?.outside_audio).length;
    const times=[...new Set(adjusted.map(id=>byId.get(id)).filter(Boolean).map(row=>time(row.start_sec)))];
    const timeList=times.length?tr("warn.adjustedTimes",{times:`${times.slice(0,6).join(sep)}${times.length>6?tr("warn.etc"):""}`}) :"";
    lines.push(tr("warn.adjusted",{
      count:adjusted.length,
      excluded:excluded?tr("warn.adjustedExcluded",{count:excluded}):"",
      times:timeList,
    }));
  }
  if(forced.length)lines.push(tr("warn.forced",{count:forced.length,times:`${forced.slice(0,6).map(time).join(sep)}${forced.length>6?tr("warn.etc"):""}`}));
  if(checks.length){
    const differ=checks.filter(check=>!check.agree);
    const list=`${differ.slice(0,6).map(check=>`${time(check.cut_sec)}（${cutCheckReasons(check)}）`).join(sep)}${differ.length>6?tr("warn.etc"):""}`;
    lines.push(tr("warn.checks",{
      ok:checks.length-differ.length,
      differ:differ.length?tr("warn.checksDiffer",{count:differ.length,list}):"",
    }));
  }
  return [...lines,...other].join("\n");
}
// 把警示轉成可跳轉的待確認位置；片段尚未載入時先記下 ID，載入後再補標記。
let review={meta:null,targets:[],ids:new Set(),cursor:-1,timer:null};
function reviewKindLabel(kind){ return tr(`reviewKind.${kind}`); }
function nearestSegment(sec){ let found=null;for(const row of rows){if(row.start_sec>sec)break;found=row.segment_id;}return found??rows[0]?.segment_id??null; }
function reviewTargets(warnings,checks){
  const byId=new Map(rows.map(row=>[row.segment_id,row]));
  const targets=[];
  for(const code of warnings){
    const id=/^timestamp_adjusted@(\d+):/.exec(code),cut=/^boundary_forced@([\d.]+)/.exec(code);
    if(id){const n=Number(id[1]),row=byId.get(n);targets.push({id:n,sec:row?.start_sec??null,kind:row?.outside_audio?"excluded":"adjusted"});}
    else if(cut){const sec=Number(cut[1]);targets.push({id:nearestSegment(sec),sec,kind:"forced"});}
  }
  for(const check of checks)if(!check.agree)targets.push({id:check.segment_ids?.[check.segment_ids.length-1]??nearestSegment(check.cut_sec),sec:check.cut_sec,kind:"check",check:String(check.cut_sec)});
  return targets.sort((a,b)=>(a.sec??Infinity)-(b.sec??Infinity));
}
function renderNotice(meta){
  review.meta=meta;review.cursor=-1;
  for(const id of review.ids)setClass(editor?.sourceNodes.get(id),"needs-review",false);
  const warnings=meta?.warnings||[],checks=meta?.cut_checks||[];
  const targets=meta?reviewTargets(warnings,checks):[];
  review.targets=targets;review.ids=new Set(targets.map(t=>t.id).filter(id=>id!=null));
  for(const id of review.ids)setClass(editor?.sourceNodes.get(id),"needs-review",true);
  const other=warnings.filter(code=>!/^(timestamp_adjusted|boundary_forced)@/.test(code)).length;
  $("notice").hidden=!targets.length&&!other&&!checks.length;
  $("nextReview").textContent=tr("notice.next");
  if($("notice").hidden)return;
  const counts={};for(const t of targets)counts[t.kind]=(counts[t.kind]||0)+1;
  const parts=["excluded","adjusted","forced","check"].filter(kind=>counts[kind]).map(kind=>uiLang()==="en"?`${counts[kind]} ${reviewKindLabel(kind)}`:`${counts[kind]} 處${reviewKindLabel(kind)}`);
  if(other)parts.push(tr("notice.otherWarnings",{count:other}));
  setClass($("notice"),"ok",!targets.length&&!other);
  $("noticeTitle").textContent=parts.length?tr("notice.reviewPrefix",{parts:parts.join(tr("notice.sep"))}):tr("notice.allConsistent",{count:checks.length});
  $("nextReview").hidden=!targets.length;
  // 同一時間點常有多段（例如連續被排除的生成文字），合併為一個「時間 ×n」按鈕，重複點選依序跳到下一段。
  const groups=new Map();
  for(const target of targets){
    const label=target.sec!=null?time(target.sec):tr("notice.segLabel",{id:target.id});
    if(!groups.has(label))groups.set(label,[]);
    groups.get(label).push(target);
  }
  const shown=[...groups].slice(0,12);
  const chips=shown.map(([label,members])=>{
    const button=document.createElement("button");button.type="button";button.className="secondary time-chip";
    button.textContent=members.length>1?`${label} ×${members.length}`:label;
    const kinds=[...new Set(members.map(m=>reviewKindLabel(m.kind)))].join(tr("notice.listSep"));
    button.title=members.length>1?tr("notice.chipTitleMulti",{count:members.length,kinds}):tr("notice.chipTitleSingle",{kinds});
    let next=0;
    button.onclick=()=>{jumpToTarget(members[next]);next=(next+1)%members.length;};
    return button;
  });
  const rest=shown.reduce((sum,[,members])=>sum-members.length,targets.length);
  if(rest>0)chips.push(chip(tr("notice.moreCount",{count:rest})));
  $("noticeChips").replaceChildren(...chips);
  $("noticeText").textContent=warningSummary(warnings,checks);
}
function refreshNoticeSoon(){ clearTimeout(review.timer);review.timer=setTimeout(()=>{if(review.meta&&review.meta===selected)renderNotice(review.meta);},150); }
function flash(node){
  if(!node)return;
  node.scrollIntoView?.({block:"center",behavior:scrollBehavior()});
  setClass(node,"flash",true);setTimeout(()=>setClass(node,"flash",false),1600);
}
function jumpToTarget(target){
  const node=(target.check&&editor?.checkEls?.get(target.check))||editor?.sourceNodes.get(target.id);
  if(node){flash(node);node.querySelector?.("textarea")?.focus({preventScroll:true});}
  else message(tr("warn.segmentMissing"));
}
function nextReview(){
  if(!review.targets.length)return;
  review.cursor=(review.cursor+1)%review.targets.length;
  jumpToTarget(review.targets[review.cursor]);
  $("nextReview").textContent=tr("notice.nextProgress",{index:review.cursor+1,total:review.targets.length});
}
function append(row){
  if(row.segment_id<=lastId)return;
  pendingRows.set(row.segment_id,row);
  while(pendingRows.has(lastId+1)){
    const next=pendingRows.get(lastId+1);pendingRows.delete(lastId+1);appendNext(next);
  }
}
function nearBottom(){ const box=$("transcript");return !(box.scrollHeight-box.scrollTop-box.clientHeight>80); }
function updateJumpLatest(){ $("jumpLatest").hidden=!live()||!rows.length||nearBottom(); }
function appendNext(row){
  const follow=live()&&nearBottom()&&!$("transcript").contains?.(document.activeElement);
  if(!rows.length&&!editor?.ready)$("transcript").replaceChildren();
  rows.push(row);lastId=row.segment_id;
  const node=document.createElement("div");node.className="segment";
  const stamp=document.createElement("time");stamp.textContent=time(row.start_sec);
  const text=editor?.ready?editControls(row):document.createElement("span");
  if(!editor?.ready)text.textContent=row.text;
  node.append(stamp,text);$("transcript").append(node);$("copy").disabled=false;
  if(editor?.ready){editor.sourceNodes.set(row.segment_id,node);mountInserted(row.segment_id);mountCutChecks();}
  if(review.ids.has(row.segment_id))setClass(node,"needs-review",true);
  if(review.meta&&review.targets.some(t=>t.sec==null))refreshNoticeSoon();
  if(follow){const box=$("transcript");box.scrollTop=box.scrollHeight;}
  updateJumpLatest();
}
function showSaveStatus(){
  $("saveStatus").textContent=!editor?"":editor.error?editor.error:editor.saving?tr("save.saving"):editor.dirty.size?tr("save.dirty"):editor.ready?tr("save.saved"):tr("save.loading");
  $("retrySave").hidden=!editor?.error;
  $("addFirst").disabled=!editor?.ready||!!editor?.inserting;
}
function queueRevision(row){
  editor.map.set(row.key,row);editor.dirty.set(row.key,row);editor.error="";
  clearTimeout(editor.timer);editor.timer=setTimeout(()=>flushEdits(),600);
  showSaveStatus();updateButtons();
}
async function flushEdits(){
  const current=editor;
  if(!current)return true;
  clearTimeout(current.timer);
  if(current.saving){await current.saving;if(current.error)return false;return flushEdits();}
  current.saving=(async()=>{
    try{
      while(current.dirty.size){
        const [key,row]=current.dirty.entries().next().value;
        const state=await api(`/api/jobs/${current.job}/revisions`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({version:current.version,row})});
        current.version=state.version;
        if(current.dirty.get(key)===row)current.dirty.delete(key);
      }
      current.error="";
    }catch(error){current.error=tr("save.error",{msg:error.message});}
  })();
  showSaveStatus();updateButtons();
  await current.saving;current.saving=null;
  showSaveStatus();updateButtons();
  return !current.dirty.size&&!current.error;
}
function editControls(original,inserted=null,stampNode=null){
  const key=inserted?.key||`s:${original.segment_id}`;
  const stampLabel=()=>inserted?tr("seg.inserted"):time(original.start_sec);
  const box=document.createElement("div");box.className="segment-editor";
  const input=document.createElement("textarea");input.rows=2;input.maxLength=12000;
  let value=editor.map.get(key)||{key,anchor:0,text:original.text,deleted:!!original?.outside_audio&&!inserted,start_sec:null,end_sec:null};
  input.value=value.text;input.disabled=value.deleted;input.rows=1;
  const fit=()=>{if(nativeFit)return;if(input.style&&input.scrollHeight){input.style.height="auto";input.style.height=`${input.scrollHeight}px`;}};
  if(!nativeFit)requestFrame(fit);
  const tools=document.createElement("div");tools.className="edit-tools";
  const remove=document.createElement("button");remove.type="button";remove.className="secondary";
  const syncRemoveLabel=()=>{
    const label=stampLabel();
    remove.textContent=value.deleted?tr("seg.restoreDelete"):tr("seg.delete");
    remove.setAttribute?.("aria-label",tr(value.deleted?"seg.ariaRestoreDelete":"seg.ariaDelete",{stamp:label}));
  };
  let outsideNote=null,restore=null;
  const addButtons=[];
  const timeFields=[];
  const syncLabels=()=>{
    const label=stampLabel();
    if(stampNode&&inserted)stampNode.textContent=label;
    input.setAttribute?.("aria-label",inserted?tr("seg.ariaNew"):tr("seg.ariaEdit",{stamp:label}));
    syncRemoveLabel();
    if(outsideNote)outsideNote.textContent=tr("seg.outsideNote");
    if(restore){
      restore.textContent=tr("seg.restoreOriginal");
      restore.setAttribute?.("aria-label",tr("seg.ariaRestoreOriginal",{stamp:label}));
    }
    for(const {btn,kindKey} of addButtons){
      const action=tr(kindKey);
      btn.textContent=action;
      btn.setAttribute?.("aria-label",tr("seg.ariaAdd",{stamp:label,action}));
    }
    for(const {field,labelKey} of timeFields){
      const text=tr(labelKey);
      field.placeholder=text;
      field.setAttribute?.("aria-label",text);
    }
  };
  // 只有與原文不同時才顯示「還原原文」，並標記已修訂。
  function markEdited(){
    if(inserted)return;
    const edited=value.text!==original.text||value.deleted!==!!original.outside_audio;
    setClass(box,"edited",edited);if(restore)restore.hidden=!edited;
  }
  function change(patch){value={...value,...patch};queueRevision(value);markEdited();}
  input.oninput=()=>{change({text:input.value});fit();};
  input.onkeydown=event=>{
    if(composing(event))return;
    if(event.altKey&&(event.key==="ArrowUp"||event.key==="ArrowDown")){event.preventDefault();moveFocus(box,event.key==="ArrowUp"?-1:1);}
    else if(event.ctrlKey&&event.key==="Enter"&&!inserted){event.preventDefault();insertSentence(original.segment_id);}
    else if(event.key==="Escape")input.blur();
  };
  remove.onclick=()=>{value={...value,deleted:!value.deleted};change({deleted:value.deleted});input.disabled=value.deleted;syncRemoveLabel();};
  tools.append(remove);
  if(!inserted&&original.outside_audio){outsideNote=document.createElement("span");outsideNote.className="hint outside-note";tools.append(outsideNote);}
  if(!inserted){
    restore=document.createElement("button");restore.type="button";restore.className="secondary";
    restore.onclick=()=>{input.value=original.text;input.disabled=false;value={...value,deleted:false};syncRemoveLabel();change({text:original.text,deleted:false});};
    tools.append(restore);
    for(const [kindKey,anchor] of [["seg.addBefore",original.segment_id-1],["seg.addAfter",original.segment_id]]){
      const btn=document.createElement("button");btn.type="button";btn.className="secondary";
      btn.onclick=()=>insertSentence(anchor);tools.append(btn);
      addButtons.push({btn,kindKey});
    }
  }else{
    const fields={};
    for(const [name,labelKey] of [["start_sec","seg.startSec"],["end_sec","seg.endSec"]]){
      const field=document.createElement("input");field.type="number";field.min="0";field.step="0.001";field.value=value[name]??"";fields[name]=field;tools.append(field);
      field.oninput=()=>change({start_sec:fields.start_sec.value===""?null:Number(fields.start_sec.value),end_sec:fields.end_sec.value===""?null:Number(fields.end_sec.value)});
      timeFields.push({field,labelKey});
    }
  }
  syncLabels();
  editor.refreshers?.push(syncLabels);
  markEdited();
  box.append(input,tools);return box;
}
function requestFrame(fn){ if(typeof requestAnimationFrame==="function")requestAnimationFrame(fn); }
function moveFocus(box,step){
  const fields=[...($("transcript").querySelectorAll?.("textarea")||[])];
  const next=fields[fields.indexOf(box.querySelector?.("textarea"))+step];
  if(next){next.focus();next.scrollIntoView?.({block:"nearest"});}
}
function mountInserted(anchor){
  if(!editor?.ready)return;
  for(const row of editor.map.values()){
    if(!row.key.startsWith("u:")||row.anchor!==anchor||editor.mounted.has(row.key))continue;
    editor.mounted.add(row.key);
    const node=document.createElement("div");node.className="segment inserted";node.dataset.key=row.key;
    const stamp=document.createElement("time");
    node.append(stamp,editControls(null,row,stamp));
    const next=editor.sourceNodes.get(anchor+1);
    if(next)$("transcript").insertBefore(node,next);else $("transcript").append(node);
  }
}
async function insertSentence(anchor){
  const current=editor;
  if(!current?.ready||current.inserting)return;
  current.inserting=true;showSaveStatus();
  try{
    if(!await flushEdits())return;
    current.saving=api(`/api/jobs/${current.job}/revisions`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({version:current.version,row:{key:"new",anchor,text:"",deleted:false,start_sec:null,end_sec:null}})});
    showSaveStatus();
    const state=await current.saving;current.version=state.version;
    for(const row of state.rows)if(!current.dirty.has(row.key))current.map.set(row.key,row);
    mountInserted(anchor);
  }catch(error){current.error=tr("save.insertError",{msg:error.message});}
  finally{current.saving=null;current.inserting=false;$("copy").disabled=!editedRows().length;showSaveStatus();updateButtons();}
}
// 切點核對不一致時，在核對範圍最後一段之後附上獨立重新辨識的版本，供比對或一鍵採用。
function mountCutChecks(){
  if(!editor?.ready||!selected||selected.job_id!==editor.job)return;
  for(const check of selected.cut_checks||[]){
    const key=String(check.cut_sec);
    if(check.agree||!check.segment_ids?.length||editor.checkNodes.has(key))continue;
    const last=check.segment_ids[check.segment_ids.length-1];
    if(!editor.sourceNodes.has(last))continue;
    editor.checkNodes.add(key);
    const next=editor.sourceNodes.get(last+1),note=cutCheckNode(check);
    editor.checkEls.set(key,note);
    if(next)$("transcript").insertBefore(note,next);else $("transcript").append(note);
  }
}
function cutCheckReasons(check){
  const known=new Set(["generated","missing","repeated"]);
  return (check.reasons||[]).map(r=>known.has(r)?tr(`cutReason.${r}`):r).join(tr("notice.listSep"))||tr("cutReason.default");
}
function cutCheckApplied(check){
  return [...editor.map.values()].some(row=>row.key.startsWith("u:")&&!row.deleted&&row.anchor===check.segment_ids[0]-1&&row.text===check.text);
}
function cutCheckNode(check){
  const node=document.createElement("div");node.className="segment cut-check";
  const stamp=document.createElement("time");
  const body=document.createElement("div");
  const hint=document.createElement("p");hint.className="hint";
  const text=document.createElement("blockquote");
  const tools=document.createElement("div");tools.className="edit-tools";
  const adopt=document.createElement("button");adopt.type="button";adopt.className="secondary";
  const applied=cutCheckApplied(check);
  adopt.disabled=applied||!check.text;
  adopt.onclick=()=>adoptCutCheck(check);
  const copy=document.createElement("button");copy.type="button";copy.className="secondary";copy.disabled=!check.text;
  copy.onclick=async()=>{if(await copyText(check.text))inform(tr("cut.copied"));else message(tr("cut.copyFailed"));};
  const syncText=()=>{
    stamp.textContent=tr("cut.stamp",{time:time(check.cut_sec)});
    hint.textContent=tr("cut.hint",{
      reasons:cutCheckReasons(check),
      score:Math.round(check.score*100),
      start:time(check.start_sec),
      end:time(check.end_sec),
      first:check.segment_ids[0],
      last:check.segment_ids[check.segment_ids.length-1],
    });
    text.textContent=check.text||tr("cut.empty");
    adopt.textContent=applied?tr("cut.adopted"):tr("cut.adopt");
    copy.textContent=tr("cut.copy");
  };
  syncText();
  editor.refreshers?.push(syncText);
  tools.append(adopt,copy);body.append(hint,text,tools);node.append(stamp,body);
  return node;
}
async function adoptCutCheck(check){
  const current=editor;
  if(!current?.ready||current.inserting||!check.text||cutCheckApplied(check))return;
  const ticket=generation;
  if(!await confirmAction({
    title:tr("confirm.adoptTitle"),
    body:tr("confirm.adoptBody",{first:check.segment_ids[0],last:check.segment_ids[check.segment_ids.length-1]}),
    confirmText:tr("confirm.adoptBtn"),
  }))return;
  if(ticket!==generation||editor!==current||!current.ready||current.inserting||cutCheckApplied(check))return;
  current.inserting=true;showSaveStatus();updateButtons();
  let wrote=false,failure="";
  try{
    if(!await flushEdits())return;
    const put=async row=>{const state=await api(`/api/jobs/${current.job}/revisions`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({version:current.version,row})});current.version=state.version;wrote=true;return state;};
    for(const id of check.segment_ids){
      const original=rows.find(row=>row.segment_id===id);if(!original)continue;
      const saved=current.map.get(`s:${id}`);
      await put({key:`s:${id}`,anchor:0,text:saved?.text??original.text,deleted:true,start_sec:null,end_sec:null});
    }
    const timed=check.end_sec>check.start_sec;
    await put({key:"new",anchor:check.segment_ids[0]-1,text:check.text,deleted:false,start_sec:timed?check.start_sec:null,end_sec:timed?check.end_sec:null});
  }catch(error){failure=tr("cut.adoptPartialFailed",{msg:error.message});current.error=failure;}
  finally{current.inserting=false;showSaveStatus();updateButtons();}
  // 重新載入以重建編輯欄位；部分寫入後失敗也重新載入，畫面才與已儲存內容一致。
  if(wrote&&editor===current){await selectJob(current.job);if(failure)message(tr("cut.adoptPartialHint",{failure}));}
}
function editedRows(){
  if(!editor?.ready)return rows.filter(row=>!row.outside_audio);
  const result=[];
  const extras=anchor=>{for(const row of editor.map.values())if(row.key.startsWith("u:")&&row.anchor===anchor&&!row.deleted)result.push({...row,start_sec:row.start_sec??NaN});};
  extras(0);
  for(const row of rows){const changed=editor.map.get(`s:${row.segment_id}`);if(!(changed?changed.deleted:row.outside_audio))result.push({...row,text:changed?changed.text:row.text});extras(row.segment_id);}
  return result;
}
async function selectJob(id){
  const before=generation;
  if(editor?.inserting)return false;
  if(editor&&!await flushEdits())return false;
  if(before!==generation)return false;
  rememberWorkspaceCleared(false);
  const ticket=++generation;
  if(stream)stream.close();
  idleState=null;rows=[];lastId=0;pendingRows.clear();selected=null;editor=null;renderNotice(null);showSaveStatus();updateButtons();$("copy").disabled=true;document.querySelectorAll("[data-format]").forEach(b=>b.disabled=true);message();inform();$("transcript").replaceChildren();
  try{
    const meta=await api(`/api/jobs/${id}`);if(ticket!==generation)return;showMeta(meta);
    editor={job:id,ready:false,version:0,map:new Map(),dirty:new Map(),mounted:new Set(),sourceNodes:new Map(),checkNodes:new Set(),checkEls:new Map(),refreshers:[],saving:null,error:""};showSaveStatus();
    const revision=await api(`/api/jobs/${id}/revisions`);if(ticket!==generation)return;
    editor.version=revision.version||0;editor.map=new Map((revision.rows||[]).map(row=>[row.key,row]));editor.ready=true;
    mountInserted(0);showSaveStatus();
    // 先接收事件，再補查快照；同一份片段依 ID 去重。
    if(!terminal.has(meta.status))connect(id,ticket);
    while(ticket===generation){
      const page=await api(`/api/jobs/${id}/segments?after_id=${lastId}`);
      if(ticket!==generation)return;
      page.forEach(append);if(page.length<200)break;
      await yieldToMain();
      if(ticket!==generation)return;
    }
    if(ticket===generation&&selected)renderNotice(selected);
    if(ticket===generation)runSearch();
  }catch(error){if(ticket===generation)message(error.message);}
}
function connect(id,ticket){
  stream=new EventSource(`/api/jobs/${id}/events?after_id=${lastId}`);
  stream.addEventListener("status",e=>{if(ticket===generation)showMeta(JSON.parse(e.data));});
  stream.addEventListener("segment",e=>{if(ticket!==generation)return;const row=JSON.parse(e.data);append(row);});
  const end=async e=>{if(ticket!==generation||!e.data)return;stream.close();try{const meta=await api(`/api/jobs/${id}`);if(ticket===generation)showMeta(meta);await history();}catch(error){if(ticket===generation)message(error.message);}};
  ["done","cancelled","error"].forEach(kind=>stream.addEventListener(kind,end));
  stream.onerror=e=>{if(!e.data&&ticket===generation)message(tr("msg.sseReconnecting"));};
}
function renderHistoryItems(result, more=false){
  if(!more)$("history").replaceChildren();
  if(!more&&!result.items.length){
    const empty=document.createElement("p");empty.className="history-empty";empty.textContent=tr("history.empty");
    $("history").append(empty);
  }
  for(const meta of result.items){
    const row=document.createElement("div");row.className="historyrow";
    const name=document.createElement("button");name.type="button";name.className="secondary name";
    const titleText=meta.request.title||meta.request.source_name;
    name.textContent=titleText;
    const state=meta.status==="queued"&&meta.queue_position?tr("history.queuedPos",{pos:meta.queue_position}):(meta.status==="transcribing"&&execLabel(meta.execution_state))||statusLabel(meta.status);
    const created=i18n ? i18n.formatDate(meta.created_at) : new Date(meta.created_at).toLocaleString();
    const detail=document.createElement("small");detail.textContent=`${meta.request.submitted_by?meta.request.submitted_by+" · ":""}${created} · ${state} · ${time(meta.last_position_sec)}`;
    name.append(detail);name.onclick=()=>selectJob(meta.job_id);row.append(name);
    if(terminal.has(meta.status)){
      const del=document.createElement("button");del.type="button";del.className="secondary delete";del.textContent=tr("history.delete");
      del.setAttribute?.("aria-label",tr("history.deleteAria",{title:titleText}));
      del.onclick=async()=>{
        if(!await confirmAction({title:tr("confirm.deleteTitle"),body:tr("confirm.deleteBody",{title:titleText}),confirmText:tr("confirm.deleteBtn"),danger:true}))return;
        try{if(selected?.job_id===meta.job_id&&(editor?.inserting||!await flushEdits()))return;await api(`/api/jobs/${meta.job_id}`,{method:"DELETE"});if(selected?.job_id===meta.job_id)resetWorkspace({deleted:true});await history();}catch(e){message(e.message);}
      };
      row.append(del);
    }
    $("history").append(row);
  }
  $("more").hidden=historyOffset>=result.total;
}
async function history(more=false){
  const offset=more?historyOffset:0;
  const result=await api(`/api/jobs?offset=${offset}&limit=50`);
  setServerState(result);
  historyOffset=offset+result.items.length;
  lastHistoryResult=more&&lastHistoryResult?{...result,items:[...lastHistoryResult.items,...result.items]}:result;
  renderHistoryItems(result,more);
}
function setServerState(result){ active=result.active_id;queueIds=result.queue||[];runningJob=result.running||null;updateButtons(); }
function pollKey(){ return `${active}|${queueIds.join()}`; }
// 檢視歷史結果會關閉其餘 SSE；執行槽位與排隊（可能是其他裝置送出的）仍需獨立更新，不改動目前預覽。
async function refreshActive(){
  if(activePollPending||document.hidden)return;
  const observed=pollKey();activePollPending=true;
  try{
    const result=await api("/api/jobs?limit=1");
    if(pollKey()!==observed)return;
    setServerState(result);
    if(pollKey()!==observed)await history();
  }catch{ /* 暫時離線時保留目前狀態，下次輪詢重試。 */ }
  finally{activePollPending=false;}
}
$("form").onsubmit=async event=>{
  event.preventDefault();message();if(submitting||xhr)return;
  if(editor?.inserting)return;
  const file=$("file").files[0];if(!file)return;
  submitting=true;updateButtons();
  try{
    if(editor&&!await flushEdits())return;
    const meta=await api("/api/jobs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({source_name:file.name,expected_bytes:file.size,title:$("title").value,meeting_date:$("date").value,participants:$("participants").value,terms:$("terms").value,model:$("model").value,device:$("device").value||"auto",compute_type:$("computeType").value||"auto",device_index:Number($("deviceIndex").value||0),language:$("language").value,condition_on_previous_text:$("previousContext").checked,cpu_threads:Number($("threads").value),traditional:$("traditional").checked,submitted_by:nickname()})});
    stored(lastJobKey,meta.job_id);await selectJob(meta.job_id);await history();
    await uploadMedia(meta.job_id,file);
  }catch(error){message(error.message);}finally{submitting=false;xhr=null;try{await history();}catch{}updateButtons();}
};
function uploadMedia(id,file){
  return new Promise((resolve,reject)=>{xhr=new XMLHttpRequest();xhr.open("PUT",`/api/jobs/${id}/media`);xhr.setRequestHeader("Content-Type","application/octet-stream");xhr.setRequestHeader("X-CSRF-Token",csrf);xhr.upload.onprogress=e=>{if(selected?.job_id===id&&e.lengthComputable){$("progress").value=e.loaded/e.total*100;$("timing").textContent=tr("timing.uploading",{pct:Math.round(e.loaded/e.total*100)});}};xhr.onload=()=>{if(xhr.status>=200&&xhr.status<300)resolve();else{let text=tr("msg.uploadFailed");try{const err=JSON.parse(xhr.responseText);text=i18n?i18n.errorText(err.code,err.message):err.message;}catch{}reject(new Error(text));}};xhr.onerror=()=>reject(new Error(tr("msg.uploadNetworkError")));xhr.onabort=()=>reject(new Error(tr("msg.uploadAborted")));xhr.send(file);});
}
$("continueJob").onclick=()=>{
  if(!canContinue())return;
  const pick=$("continueFile");pick.value="";pick.click();
};
$("continueFile").onchange=async()=>{
  const file=$("continueFile").files[0];
  if(!file||!canContinue())return;
  const target=selected;message();
  if(file.size!==target.request.expected_bytes){message(tr("msg.continueSizeMismatch",{name:target.request.source_name}));return;}
  const model=$("model").value||target.request.model,threads=Number($("threads").value)||target.request.cpu_threads;
  const ticket=generation;
  if(!await confirmAction({
    title:tr("confirm.continueTitle"),
    body:tr("confirm.continueBody",{
      pos:time(target.last_position_sec),
      title:target.request.title||target.request.source_name,
      model,
      threads,
      device:$("device").value||"auto",
    }),
    confirmText:tr("confirm.continueBtn"),
  }))return;
  if(ticket!==generation||selected?.job_id!==target.job_id)return;
  submitting=true;updateButtons();
  try{
    if(editor&&!await flushEdits())return;
    const meta=await api(`/api/jobs/${target.job_id}/continue`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({expected_bytes:file.size,model,cpu_threads:threads,device:$("device").value||"auto",compute_type:$("computeType").value||"auto",device_index:Number($("deviceIndex").value||0),...(shared?{submitted_by:nickname()}:{})})});
    stored(lastJobKey,meta.job_id);await selectJob(meta.job_id);await history();
    await uploadMedia(meta.job_id,file);
  }catch(error){message(error.message);}finally{submitting=false;xhr=null;try{await history();}catch{}updateButtons();}
};
$("clearWorkspace").onclick=clearWorkspace;
$("pauseResume").onclick=async()=>{
  if(!selected||selected.status!=="transcribing"||controlPending)return;
  const id=selected.job_id,ticket=generation,state=selected.execution_state||"running";
  if(state!=="running"&&state!=="paused")return;
  controlPending=true;updateButtons();
  try{
    const meta=await api(`/api/jobs/${id}/${state==="paused"?"resume":"pause"}`,{method:"POST"});
    if(ticket===generation&&selected?.job_id===id)showMeta(meta);
  }catch(error){if(ticket===generation)message(error.message);}
  finally{controlPending=false;updateButtons();}
};
$("cancel").onclick=async()=>{
  if(!selected)return;
  const id=selected.job_id,ticket=generation;
  const owner=selected.request.submitted_by;
  const others=owner&&owner!==nickname()?tr("confirm.otherOwner",{owner}):"";
  const queued=selected.status==="queued";
  if(!await confirmAction({
    title:queued?tr("confirm.cancelQueueTitle"):tr("confirm.cancelJobTitle"),
    body:queued?tr("confirm.cancelQueueBody",{others}):tr("confirm.cancelJobBody",{others}),
    confirmText:queued?tr("confirm.cancelQueueBtn"):tr("confirm.cancelJobBtn"),
    danger:true,
  }))return;
  if(ticket!==generation||selected?.job_id!==id)return;
  try{
    const promise=api(`/api/jobs/${id}/cancel`,{method:"POST"});
    if(xhr)xhr.abort();
    const meta=await promise;
    if(ticket===generation&&selected?.job_id===id)showMeta(meta);
  }catch(error){if(ticket===generation)message(error.message);}
};
$("copy").onclick=async()=>{
  if(!selected||!editedRows().length)return;
  const ticket=generation;
  if(editor?.inserting||editor&&!editor.ready)return;
  if(editor&&!await flushEdits())return;
  if(ticket!==generation||!selected)return;
  const text=tr("copy.header",{status:statusLabel(selected.status),incomplete:selected.status!=="completed"?tr("copy.incomplete"):""})+editedRows().map(r=>`[${Number.isFinite(r.start_sec)?time(r.start_sec):tr("copy.timeUnset")}] ${r.text}`).join("\n");
  if(await copyText(text)){
    if(ticket===generation)inform(tr("copy.success"));
  }else{
    if(ticket!==generation)return;
    message(tr("copy.failed"));
    const range=document.createRange();range.selectNodeContents($("transcript"));
    const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
  }
};

document.querySelectorAll("[data-format]").forEach(button=>button.onclick=async()=>{
  if(!selected)return;
  $("exportMenu").hidePopover?.();
  const ticket=generation;
  if(button.dataset.variant!=="raw"){
    if(editor?.inserting||(editor&&!editor.ready))return;
    if(editor&&!await flushEdits())return;
  }
  if(ticket!==generation||!selected)return;
  try{
    const response=await fetch(`/api/jobs/${selected.job_id}/export?format=${button.dataset.format}&variant=${button.dataset.variant||"display"}&lang=${encodeURIComponent(uiLang())}`);
    if(!response.ok){
      const err=await response.json();
      throw new Error(i18n?i18n.errorText(err.code,err.message):err.message);
    }
    const url=URL.createObjectURL(await response.blob());
    const link=document.createElement("a");link.href=url;
    const encoded=response.headers.get("Content-Disposition")?.split("filename*=UTF-8''")[1];
    link.download=encoded?decodeURIComponent(encoded):tr("export.defaultFile",{ext:button.dataset.format});
    document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }catch(error){if(ticket===generation)message(error.message);}
});
$("retrySave").onclick=()=>flushEdits();
$("nextReview").onclick=nextReview;
// 逐字稿搜尋：比對可見文字或編輯中的內容，以整列高亮，Enter／↓ 下一筆。
let search={matches:[],index:-1};
function segmentText(node){ const field=node.querySelector?.("textarea");return (field?field.value:node.textContent)||""; }
function runSearch(){
  for(const node of search.matches){setClass(node,"match",false);setClass(node,"current-match",false);}
  const query=String($("search").value||"").trim().toLowerCase();
  const nodes=[...($("transcript").querySelectorAll?.(".segment")||[])];
  search={matches:query?nodes.filter(node=>segmentText(node).toLowerCase().includes(query)):[],index:-1};
  for(const node of search.matches)setClass(node,"match",true);
  $("searchCount").textContent=query?(search.matches.length?tr("search.count",{count:search.matches.length}):tr("search.none")):"";
  $("searchPrev").disabled=$("searchNext").disabled=!search.matches.length;
}
function stepSearch(step){
  if(!search.matches.length)return;
  setClass(search.matches[search.index],"current-match",false);
  search.index=(search.index+step+search.matches.length)%search.matches.length;
  const node=search.matches[search.index];setClass(node,"current-match",true);
  node.scrollIntoView?.({block:"center"});
  $("searchCount").textContent=tr("search.position",{index:search.index+1,total:search.matches.length});
}
function clearSearch(){ $("search").value="";runSearch(); }
let searchTimer=null;
$("search").oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(runSearch,150);};
$("search").onkeydown=event=>{if(composing(event))return;if(event.key==="Enter"){event.preventDefault();if(!search.matches.length)runSearch();stepSearch(event.shiftKey?-1:1);}else if(event.key==="Escape")clearSearch();};
$("searchNext").onclick=()=>stepSearch(1);$("searchPrev").onclick=()=>stepSearch(-1);
$("transcript").onscroll=updateJumpLatest;
$("jumpLatest").onclick=()=>{const box=$("transcript");box.scrollTo?.({top:box.scrollHeight,behavior:scrollBehavior()});};
$("addFirst").onclick=()=>insertSentence(0);
if(typeof window!=="undefined")window.addEventListener("beforeunload",event=>{if(editor?.dirty.size||editor?.saving||editor?.inserting){event.preventDefault();event.returnValue="";}});
$("refresh").onclick=()=>history().catch(e=>message(e.message));$("more").onclick=()=>history(true).catch(e=>message(e.message));
function updateFileInfo(){
  const file=$("file").files?.[0];
  if(file){$("fileInfo").textContent=`${file.name} · ${(file.size/1024**2).toFixed(1)} MiB`;setClass($("dropzone"),"has-file",true);}
  else{$("fileInfo").textContent=tr("dropzone.empty");setClass($("dropzone"),"has-file",false);}
}
$("file").onchange=updateFileInfo;
const zone=$("dropzone");zone.ondragover=e=>{e.preventDefault();zone.classList.add("over");};zone.ondragleave=()=>zone.classList.remove("over");zone.ondrop=e=>{e.preventDefault();if($("file").disabled)return;zone.classList.remove("over");if(e.dataTransfer.files.length!==1){message(tr("msg.singleFileOnly"));return;}$("file").files=e.dataTransfer.files;$("file").onchange();};
let cpuSlowModels=new Set(),yueModels=new Set(),languageNotice="";
// 只有 large-v3 系列支援粵語；換成不支援的模型時改回中文並說明原因。
function syncLanguageAvailability(){
  const supported=yueModels.has($("model").value);
  $("langYue").disabled=!supported;
  if(!supported&&$("language").value==="yue"){$("language").value="zh";$("traditional").checked=true;languageNotice="lang.yueReset";}
}
function updateModelWarning(){
  syncLanguageAvailability();
  const model=$("model").value,device=$("device").value||"auto",lang=$("language").value||"zh";
  const parts=[];
  if(languageNotice)parts.push(tr(languageNotice));
  if(cpuSlowModels.has(model)&&device!=="cuda"){
    parts.push(tr(device==="cpu"?"model.warnCpu":"model.warnAuto",{model}));
  }
  if(model==="breeze-asr-25"&&!["zh","en","auto","mixed"].includes(lang)){
    parts.push(tr("model.warnBreezeLang"));
  }
  $("modelWarning").textContent=parts.join("\n");
}
const moreLanguages=new Set(["mixed","yue","fr","de","es","vi","th"]);
let moreLanguagesOpen=false;
function renderMoreLanguagesToggle(){
  const toggle=$("moreLanguagesToggle");
  toggle.textContent=tr(moreLanguagesOpen?"lang.showLess":"lang.showMore");
  toggle.setAttribute?.("aria-expanded",String(moreLanguagesOpen));
}
// 常用語言直接列出，其他收在「更多語言」群組；收合時若正選著其中一項就改回中文。
function setMoreLanguages(open){
  moreLanguagesOpen=open;
  const group=$("moreLanguages");group.hidden=!open;group.disabled=!open;
  renderMoreLanguagesToggle();
  if(!open&&moreLanguages.has($("language").value)){$("language").value="zh";$("language").onchange();}
}
$("moreLanguagesToggle").onclick=()=>{setMoreLanguages(!moreLanguagesOpen);if(moreLanguagesOpen)$("language").focus?.();};
$("language").onchange=()=>{
  languageNotice="";
  const lang=$("language").value;
  if(!["zh","yue","auto","mixed"].includes(lang))$("traditional").checked=false;
  else if(lang==="zh")$("traditional").checked=true;
  updateModelWarning();
};
$("nickname").onchange=()=>stored(nicknameKey,String($("nickname").value||"").trim());
$("model").onchange=()=>{languageNotice="";updateModelWarning();};$("device").onchange=updateModelWarning;
function durationText(seconds){ return seconds%3600===0?tr("unit.hours",{n:seconds/3600}):tr("unit.minutes",{n:Math.round(seconds/60)}); }
function renderModels(models, keepSelected=true){
  const previous=keepSelected?$("model").value:"";
  $("model").replaceChildren();
  for(const model of models){
    const option=document.createElement("option");
    option.value=model.name;
    option.textContent=`${model.name} · ${tr(model.ready?"model.ready":"model.unready")}`;
    option.disabled=!model.ready;
    $("model").append(option);
  }
  modelsReady=models.some(m=>m.ready);
  if(previous&&models.some(m=>m.name===previous&&m.ready))$("model").value=previous;
  else if(models.find(m=>m.name==="small")?.ready)$("model").value="small";
  $("modelHelp").textContent=tr(modelsReady?"model.helpReady":"model.helpMissing");
}
function refreshDynamicLanguage(){
  if(lastMaxDurationSec!==null)$("durationLimit").textContent=durationText(lastMaxDurationSec);
  if(modelsList.length)renderModels(modelsList,true);
  updateModelWarning();
  updateFileInfo();
  if(editor?.refreshers)for(const fn of editor.refreshers)fn();
  if(lastHistoryResult)renderHistoryItems(lastHistoryResult,false);
  renderMoreLanguagesToggle();
  if(selected)showMeta(selected);
  else renderIdle();
  updateButtons();
  showSaveStatus();
  if(search.matches.length||$("search").value){
    if(search.index>=0&&search.matches.length)$("searchCount").textContent=tr("search.position",{index:search.index+1,total:search.matches.length});
    else runSearch();
  }
}
i18n?.onChange(refreshDynamicLanguage);
function bindDialogLightDismiss(){
  const dialog=$("confirmDialog");
  if(!dialog||typeof HTMLDialogElement==="undefined"||"closedBy" in HTMLDialogElement.prototype)return;
  let pressedOutside=false;
  const outside=(e)=>{const r=dialog.getBoundingClientRect();return e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom;};
  dialog.addEventListener?.("pointerdown",e=>{pressedOutside=outside(e);});
  dialog.addEventListener?.("pointerup",e=>{if(pressedOutside&&outside(e))dialog.close("");});
}
async function init(){
  bindDialogLightDismiss();
  const ticket=generation;
  const config=await api("/api/session");csrf=config.csrf;
  $("logoutForm").hidden=!config.can_logout;
  shared=!!config.shared;$("nicknameField").hidden=!shared;
  if(shared)$("nickname").value=stored(nicknameKey);
  lastMaxDurationSec=config.max_duration_sec;
  $("durationLimit").textContent=durationText(config.max_duration_sec);
  modelsList=await api("/api/models");
  cpuSlowModels=new Set(modelsList.filter(m=>m.cpu_slow).map(m=>m.name));
  yueModels=new Set(modelsList.filter(m=>m.yue).map(m=>m.name));
  renderModels(modelsList,false);
  updateModelWarning();
  await history();await restoreWorkspace(ticket);updateButtons();
  setInterval(refreshActive,2000);
  document.addEventListener?.("visibilitychange",()=>{if(!document.hidden)refreshActive();});
}
renderIdle();renderMoreLanguagesToggle();
init().catch(e=>message(e.message));
