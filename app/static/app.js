"use strict";
const $ = id => document.getElementById(id);
const terminal = new Set(["completed", "cancelled", "failed", "interrupted"]);
const labels = {uploading:"上傳中",queued:"排隊中",validating:"檢查媒體",loading_model:"載入模型",decoding:"解碼音軌",transcribing:"轉錄中",cancelling:"取消中",completed:"已完成",cancelled:"已取消（部分結果）",failed:"失敗（部分結果）",interrupted:"已中斷（部分結果）"};
let csrf = "", selected = null, active = null, stream = null, xhr = null;
let pendingRows = new Map();
let rows = [], lastId = 0, generation = 0, modelsReady = false, historyOffset = 0;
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
const executionLabels={pause_requested:"等待目前推論完成後暫停",paused:"已暫停轉錄",resume_requested:"繼續轉錄中…"};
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
function confirmAction({title="確認操作", body, confirmText="確認", cancelText="取消", danger=false}){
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
const baseTitle = "會議逐字稿 · 本機離線";
const defaultExportNote = "MD 已附 AI 整理指示 · 結果不會自動送至外部 AI · 重要術語與決議請回查";
// 測試環境的假節點沒有 classList，統一以 className 字串切換。
function setClass(node,name,on){ if(!node)return; const list=String(node.className||"").split(/\s+/).filter(c=>c&&c!==name); if(on)list.push(name); node.className=list.join(" "); }
function chip(text,kind=""){ const node=document.createElement("span");node.className=`chip${kind?" "+kind:""}`;node.textContent=text;return node; }
function time(seconds) { if(!Number.isFinite(seconds)||seconds<0)return "未知"; const n=Math.round(seconds);return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(x=>String(x).padStart(2,"0")).join(":"); }
async function api(path, options={}) {
  const response = await fetch(path,{...options,headers:{"X-CSRF-Token":csrf,...options.headers}});
  // 區網登入逾期或改密碼後，回到登入頁。
  if(response.status===401&&typeof location!=="undefined")location.href="/login";
  if(!response.ok){let error;try{error=await response.json();}catch{error={message:"本機服務回應異常。"};}throw new Error(error.message);}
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
  $("startLabel").textContent=locked?"上傳中…":!modelsReady?"尚無可用模型":serverBusy()?"加入排隊":"開始轉錄";
  $("formFields").disabled=locked;$("file").disabled=locked;
  setClass($("setupPanel"),"busy",locked);
  $("cancel").disabled=!live()||selected.status==="cancelling";
  const state=selected?.execution_state||"running";
  const pending=state==="pause_requested"||state==="resume_requested";
  $("pauseResume").disabled=controlPending||!selected||selected.status!=="transcribing"||pending;
  $("pauseResume").textContent=state==="paused"?"繼續轉錄":state==="pause_requested"?"等待暫停…":state==="resume_requested"?"等待繼續…":"暫停轉錄";
  // 一般轉錄中不常駐說明，改放在按鈕提示；只有需要使用者注意的狀態才顯示。
  $("pauseResume").title=selected?.status==="transcribing"?"暫停會等待目前推論完成；不會立即中止原生運算。":"模型載入與解碼期間無法暫停。";
  $("pauseHint").textContent=!selected?"":selected.status==="transcribing"?state==="paused"?"模型與音訊仍占用記憶體，可繼續校稿。關閉服務後無法接續。":pending?(selected.control_wait_sec>=15?"仍在等待工作程序確認；可取消轉錄，已保存文字不受影響。":"正在等待工作程序確認，已產生的片段會先保存。"):"":continuable.has(selected.status)&&selected.segment_count?"可從已保存位置續跑：需重新選擇同一個原始檔，接縫附近請回聽確認。":"";
  $("continueJob").disabled=!canContinue();
  $("continueJob").hidden=!selected||!continuable.has(selected.status)||!selected.segment_count;
  $("clearWorkspace").disabled=!canClearWorkspace();
  const hint=submitting||xhr?"正在送出任務，請待上傳完成後再清除。":!selected?"請先開啟一份已結束的紀錄。":!terminal.has(selected.status)?"此任務尚未結束，暫時無法清除。":"只清空顯示，歷史結果保留。";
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
  const who=run.request.submitted_by?`${run.request.submitted_by}的`:"";
  const left=etaSec(run);
  const waiting=queueIds.length;
  $("queueHint").textContent=`目前正在處理${who}「${run.request.title||run.request.source_name}」${left!==null?`，約剩 ${Math.max(1,Math.ceil(left/60))} 分鐘`:""}${waiting?`；另有 ${waiting} 個排隊中`:""}。現在送出會排在後面，輪到時自動開始；上傳完成後即可關閉此頁。`;
  $("queueHint").hidden=false;
}
// 未完成時下載只是部分結果，主按鈕降級並註明截止位置，避免誤以為是完整稿。
function updateExportState(){
  const complete=selected?.status==="completed";
  document.querySelectorAll("[data-format]").forEach(button=>{if(button.dataset.format==="md")button.className=complete||!selected?"":"secondary";});
  $("exportNote").textContent=!selected||complete?defaultExportNote:selected.status==="queued"?"排隊中，開始轉錄後才會有內容。":!terminal.has(selected.status)?`轉錄進行中：下載內容只到 ${time(selected.last_position_sec)}，完成後請再下載完整版。`:"此紀錄未完成，匯出內容為部分結果。";
}
function rememberWorkspaceCleared(value){
  workspaceCleared=value;
  try { if(value)sessionStorage.setItem(workspaceStorageKey,"1");else sessionStorage.removeItem(workspaceStorageKey); } catch { /* 儲存受阻仍可清除目前畫面。 */ }
}
function resetWorkspace({cleared=false,deleted=false}={}){
  ++generation;
  if(stream){stream.close();stream=null;}
  selected=null;rows=[];lastId=0;pendingRows.clear();
  editor=null;showSaveStatus();
  $("jobTitle").textContent="逐字稿";
  $("progress").value=0;
  $("status").textContent=cleared?"工作區已清除，結果仍保留於本機歷史。":deleted?"結果已刪除。":"選擇檔案，開始第一份會議逐字稿。";
  $("timing").textContent="模型載入與解碼期間不顯示估計百分比。";
  $("runChips").replaceChildren();$("runDetails").hidden=true;document.title=baseTitle;
  message();inform();renderNotice(null);clearSearch();
  const box=document.createElement("div");box.className="empty";
  if(emptyMark)box.append(emptyMark.cloneNode(true));
  const title=document.createElement("h3");title.textContent=cleared?"工作區已清除":deleted?"結果已刪除":"從一段錄音開始";
  const detail=document.createElement("p");detail.textContent=cleared?"結果仍保留於本機歷史，選取紀錄即可重新開啟。":deleted?"請從本機歷史選擇其他紀錄。":"完成一段，就會在這裡留下帶時間戳的文字。";
  box.append(title,detail);$("transcript").replaceChildren(box);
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
  selected=meta;
  if(terminal.has(meta.status)&&active===meta.job_id)active=null;
  $("jobTitle").textContent=meta.request.title||meta.request.source_name;
  const ratio=meta.duration_sec?Math.min(99,100*meta.last_position_sec/meta.duration_sec):null;
  const label=meta.status==="queued"&&meta.queue_position?`排隊中 · 第 ${meta.queue_position} 位`:(meta.status==="transcribing"&&executionLabels[meta.execution_state])||labels[meta.status]||meta.status;
  const percent=meta.status==="transcribing"&&ratio!==null?Math.floor(ratio):null;
  $("status").textContent=percent!==null?`${label} · ${percent}%`:label;
  const name=meta.request.title||meta.request.source_name;
  document.title=meta.status==="completed"?`✓ ${name} · ${baseTitle}`:percent!==null?`${percent}% ${name} · ${baseTitle}`:baseTitle;
  if(meta.status==="completed")$("progress").value=100;
  else if(meta.status==="transcribing"&&ratio!==null)$("progress").value=ratio;
  else if(terminal.has(meta.status)||meta.status==="queued")$("progress").value=ratio||0;
  else $("progress").removeAttribute("value");
  const activeElapsed=meta.active_elapsed_sec??meta.elapsed_sec;
  const running=!meta.execution_state||meta.execution_state==="running";
  const left=etaSec(meta);
  const eta=left!==null?`約 ${time(left)}`:running?"估算中…":"暫停估算";
  $("timing").textContent=meta.status==="queued"?"輪到時會自動開始；可以關閉此頁，稍後再回來查看。":`已處理 ${time(meta.last_position_sec)} / ${time(meta.duration_sec)}${terminal.has(meta.status)?"":` · 剩餘 ${eta}`}`;
  $("timingDetail").textContent=`${runStart(meta)?"本次續跑":"總"}耗時 ${time(meta.elapsed_sec)} · 活動 ${time(activeElapsed)} · 暫停 ${time(meta.paused_sec??0)}`;
  const actual=meta.actual_device||(meta.request.device&&meta.request.device!=="cpu"?"待確認":"cpu");
  $("runInfo").textContent=`選擇 ${meta.request.device||"cpu"} · 實際 ${actual} / ${meta.compute_type||"int8"}${meta.actual_device_index!=null?" · GPU "+meta.actual_device_index:""}${meta.request.model?" · 模型 "+meta.request.model:""}${meta.fallback_reason?" · 回退原因："+meta.fallback_reason:""}`;
  const waiting=meta.status==="queued"||meta.status==="uploading";
  $("runChips").replaceChildren(...(waiting?[]:[chip(`${actual==="cuda"?"GPU":actual.toUpperCase()} · ${meta.compute_type||"int8"}`)]),...(meta.fallback_reason?[chip("已回退 CPU，速度較慢","warn")]:[]),...(meta.request.submitted_by?[chip(`送出：${meta.request.submitted_by}`)]:[]));
  $("runDetails").hidden=false;
  if(meta.error)message(meta.error);else if(finished)inform("轉錄完成，可下載整理用 MD。");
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
    else other.push(code.startsWith("source_duration_mismatch")?"續跑來源的實際音軌長度與原任務略有差異，請確認是同一檔案。":code);
  }
  const lines=[];
  if(adjusted.length){
    const excluded=adjusted.filter(id=>byId.get(id)?.outside_audio).length;
    const times=[...new Set(adjusted.map(id=>byId.get(id)).filter(Boolean).map(row=>time(row.start_sec)))];
    lines.push(`分段切點附近有 ${adjusted.length} 段時間超出區塊，已調整${excluded?`；其中 ${excluded} 段無對應音訊，已自動排除（可在逐字稿中復原）`:""}。${times.length?`位置：${times.slice(0,6).join("、")}${times.length>6?" 等":""}。`:""}請回聽確認。`);
  }
  if(forced.length)lines.push(`有 ${forced.length} 處在連續說話中強制切塊：${forced.slice(0,6).map(time).join("、")}${forced.length>6?" 等":""}，請回聽確認。`);
  if(checks.length){
    const differ=checks.filter(check=>!check.agree);
    lines.push(`切點自動核對：${checks.length-differ.length} 個一致${differ.length?`；${differ.length} 個不一致：${differ.slice(0,6).map(check=>`${time(check.cut_sec)}（${cutCheckReasons(check)}）`).join("、")}${differ.length>6?" 等":""}，逐字稿中已附上核對版本，可比對後採用`:""}。`);
  }
  return [...lines,...other].join("\n");
}
// 把警示轉成可跳轉的待確認位置；片段尚未載入時先記下 ID，載入後再補標記。
let review={meta:null,targets:[],ids:new Set(),cursor:-1,timer:null};
const reviewKinds={excluded:"疑似模型生成，已排除",adjusted:"時間已調整",forced:"連續說話中強制切塊",check:"切點核對不一致"};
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
  $("nextReview").textContent="下一個待確認";
  if($("notice").hidden)return;
  const counts={};for(const t of targets)counts[t.kind]=(counts[t.kind]||0)+1;
  const parts=Object.keys(reviewKinds).filter(kind=>counts[kind]).map(kind=>`${counts[kind]} 處${reviewKinds[kind]}`);
  if(other)parts.push(`其他提醒 ${other} 則`);
  setClass($("notice"),"ok",!targets.length&&!other);
  $("noticeTitle").textContent=parts.length?`需回聽確認：${parts.join("・")}`:`切點自動核對：${checks.length} 個全部一致`;
  $("nextReview").hidden=!targets.length;
  // 同一時間點常有多段（例如連續被排除的生成文字），合併為一個「時間 ×n」按鈕，重複點選依序跳到下一段。
  const groups=new Map();
  for(const target of targets){
    const label=target.sec!=null?time(target.sec):`第 ${target.id} 段`;
    if(!groups.has(label))groups.set(label,[]);
    groups.get(label).push(target);
  }
  const shown=[...groups].slice(0,12);
  const chips=shown.map(([label,members])=>{
    const button=document.createElement("button");button.type="button";button.className="secondary time-chip";
    button.textContent=members.length>1?`${label} ×${members.length}`:label;
    const kinds=[...new Set(members.map(m=>reviewKinds[m.kind]))].join("、");
    button.title=members.length>1?`${members.length} 處：${kinds}；再點一次跳到同時間的下一處`:kinds;
    let next=0;
    button.onclick=()=>{jumpToTarget(members[next]);next=(next+1)%members.length;};
    return button;
  });
  const rest=shown.reduce((sum,[,members])=>sum-members.length,targets.length);
  if(rest>0)chips.push(chip(`另 ${rest} 處`));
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
  else message("該段尚未載入或已不在目前逐字稿。");
}
function nextReview(){
  if(!review.targets.length)return;
  review.cursor=(review.cursor+1)%review.targets.length;
  jumpToTarget(review.targets[review.cursor]);
  $("nextReview").textContent=`下一個待確認（${review.cursor+1}/${review.targets.length}）`;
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
  $("saveStatus").textContent=!editor?"":editor.error?editor.error:editor.saving?"儲存中…":editor.dirty.size?"等待儲存…":editor.ready?"修訂已儲存於本機":"載入修訂中…";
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
    }catch(error){current.error=`尚未儲存：${error.message}`;}
  })();
  showSaveStatus();updateButtons();
  await current.saving;current.saving=null;
  showSaveStatus();updateButtons();
  return !current.dirty.size&&!current.error;
}
function editControls(original,inserted=null){
  const key=inserted?.key||`s:${original.segment_id}`;
  const stampLabel=inserted?"人工新增":time(original.start_sec);
  const box=document.createElement("div");box.className="segment-editor";
  const input=document.createElement("textarea");input.rows=2;input.maxLength=12000;
  input.setAttribute?.("aria-label",inserted?"新增語句":`修訂 ${stampLabel} 語句`);
  let value=editor.map.get(key)||{key,anchor:0,text:original.text,deleted:!!original?.outside_audio&&!inserted,start_sec:null,end_sec:null};
  input.value=value.text;input.disabled=value.deleted;input.rows=1;
  const fit=()=>{if(nativeFit)return;if(input.style&&input.scrollHeight){input.style.height="auto";input.style.height=`${input.scrollHeight}px`;}};
  if(!nativeFit)requestFrame(fit);
  const tools=document.createElement("div");tools.className="edit-tools";
  const remove=document.createElement("button");remove.type="button";remove.className="secondary";
  const syncRemoveLabel=()=>{
    remove.textContent=value.deleted?"復原刪除":"刪除語句";
    remove.setAttribute?.("aria-label",`${value.deleted?"復原刪除":"刪除"} ${stampLabel} 語句`);
  };
  syncRemoveLabel();
  let restore=null;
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
  remove.onclick=()=>{change({deleted:!value.deleted});input.disabled=value.deleted;syncRemoveLabel();};
  tools.append(remove);
  if(!inserted&&original.outside_audio){const note=document.createElement("span");note.className="hint outside-note";note.textContent="此段起點超出分段音訊，可能是模型自行生成，已自動排除；回聽確認後可復原。";tools.append(note);}
  if(!inserted){
    restore=document.createElement("button");restore.type="button";restore.className="secondary";restore.textContent="還原原文";
    restore.setAttribute?.("aria-label",`還原 ${stampLabel} 原文`);
    restore.onclick=()=>{input.value=original.text;input.disabled=false;value={...value,deleted:false};syncRemoveLabel();change({text:original.text,deleted:false});};
    tools.append(restore);
    for(const [label,anchor] of [["前方新增",original.segment_id-1],["後方新增",original.segment_id]]){
      const add=document.createElement("button");add.type="button";add.className="secondary";add.textContent=label;
      add.setAttribute?.("aria-label",`在 ${stampLabel} ${label}語句`);
      add.onclick=()=>insertSentence(anchor);tools.append(add);
    }
  }else{
    const fields={};
    for(const [name,label] of [["start_sec","開始秒數"],["end_sec","結束秒數"]]){
      const field=document.createElement("input");field.type="number";field.min="0";field.step="0.001";field.placeholder=label;field.value=value[name]??"";field.setAttribute?.("aria-label",label);fields[name]=field;tools.append(field);
      field.oninput=()=>change({start_sec:fields.start_sec.value===""?null:Number(fields.start_sec.value),end_sec:fields.end_sec.value===""?null:Number(fields.end_sec.value)});
    }
  }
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
    const stamp=document.createElement("time");stamp.textContent="人工新增";
    node.append(stamp,editControls(null,row));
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
  }catch(error){current.error=`新增失敗：${error.message}`;}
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
const cutReasonLabels={generated:"可能有生成或錯置的文字",missing:"可能漏句",repeated:"可能重複"};
function cutCheckReasons(check){ return (check.reasons||[]).map(r=>cutReasonLabels[r]||r).join("、")||"不一致"; }
function cutCheckApplied(check){
  return [...editor.map.values()].some(row=>row.key.startsWith("u:")&&!row.deleted&&row.anchor===check.segment_ids[0]-1&&row.text===check.text);
}
function cutCheckNode(check){
  const node=document.createElement("div");node.className="segment cut-check";
  const stamp=document.createElement("time");stamp.textContent=`切點 ${time(check.cut_sec)}`;
  const body=document.createElement("div");
  const hint=document.createElement("p");hint.className="hint";
  hint.textContent=`切點核對：${cutCheckReasons(check)}（整體相符 ${Math.round(check.score*100)}%）：下面是 ${time(check.start_sec)}～${time(check.end_sec)} 第 ${check.segment_ids[0]}～${check.segment_ids[check.segment_ids.length-1]} 段的獨立重新辨識，請與上方逐字稿比對；兩者都可能有誤。`;
  const text=document.createElement("blockquote");text.textContent=check.text||"（重新辨識沒有文字：上方內容可能是模型自行生成，請回聽）";
  const tools=document.createElement("div");tools.className="edit-tools";
  const adopt=document.createElement("button");adopt.type="button";adopt.className="secondary";
  const applied=cutCheckApplied(check);
  adopt.textContent=applied?"已採用核對版本":"採用核對版本";adopt.disabled=applied||!check.text;
  adopt.onclick=()=>adoptCutCheck(check);
  const copy=document.createElement("button");copy.type="button";copy.className="secondary";copy.textContent="複製核對版本";copy.disabled=!check.text;
  copy.onclick=async()=>{if(await copyText(check.text))inform("核對版本已複製。");else message("無法自動複製，請手動選取核對版本文字。");};
  tools.append(adopt,copy);body.append(hint,text,tools);node.append(stamp,body);
  return node;
}
async function adoptCutCheck(check){
  const current=editor;
  if(!current?.ready||current.inserting||!check.text||cutCheckApplied(check))return;
  const ticket=generation;
  if(!await confirmAction({title:"採用切點核對版本",body:`以核對版本取代第 ${check.segment_ids[0]}～${check.segment_ids[check.segment_ids.length-1]} 段？
原段落會標為刪除，仍可逐段復原；新增的核對版本也可刪除。`,confirmText:"採用核對版本"}))return;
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
  }catch(error){failure=`採用核對版本未完成：${error.message}`;current.error=failure;}
  finally{current.inserting=false;showSaveStatus();updateButtons();}
  // 重新載入以重建編輯欄位；部分寫入後失敗也重新載入，畫面才與已儲存內容一致。
  if(wrote&&editor===current){await selectJob(current.job);if(failure)message(`${failure}（已儲存的部分已顯示，可逐段復原）`);}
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
  rows=[];lastId=0;pendingRows.clear();selected=null;editor=null;renderNotice(null);showSaveStatus();updateButtons();$("copy").disabled=true;document.querySelectorAll("[data-format]").forEach(b=>b.disabled=true);message();inform();$("transcript").replaceChildren();
  try{
    const meta=await api(`/api/jobs/${id}`);if(ticket!==generation)return;showMeta(meta);
    editor={job:id,ready:false,version:0,map:new Map(),dirty:new Map(),mounted:new Set(),sourceNodes:new Map(),checkNodes:new Set(),checkEls:new Map(),saving:null,error:""};showSaveStatus();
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
  stream.onerror=e=>{if(!e.data&&ticket===generation)message("連線中斷，正在重連；伺服器工作不受影響。");};
}
async function history(more=false){
  const offset=more?historyOffset:0;
  const result=await api(`/api/jobs?offset=${offset}&limit=50`);
  setServerState(result);
  if(!more)$("history").replaceChildren();
  if(!more&&!result.items.length){
    const empty=document.createElement("p");empty.className="history-empty";empty.textContent="建立任務後，紀錄會顯示在這裡。";
    $("history").append(empty);
  }
  for(const meta of result.items){
    const row=document.createElement("div");row.className="historyrow";
    const name=document.createElement("button");name.type="button";name.className="secondary name";
    const titleText=meta.request.title||meta.request.source_name;
    name.textContent=titleText;
    const state=meta.status==="queued"&&meta.queue_position?`排隊第 ${meta.queue_position} 位`:(meta.status==="transcribing"&&executionLabels[meta.execution_state])||labels[meta.status];
    const detail=document.createElement("small");detail.textContent=`${meta.request.submitted_by?meta.request.submitted_by+" · ":""}${new Date(meta.created_at).toLocaleString()} · ${state} · ${time(meta.last_position_sec)}`;
    name.append(detail);name.onclick=()=>selectJob(meta.job_id);row.append(name);
    if(terminal.has(meta.status)){const del=document.createElement("button");del.type="button";del.className="secondary delete";del.textContent="刪除";del.setAttribute?.("aria-label",`刪除「${titleText}」`);del.onclick=async()=>{if(!await confirmAction({title:"刪除本機紀錄",body:`刪除「${titleText}」？原始錄影不受影響。`,confirmText:"刪除",danger:true}))return;try{if(selected?.job_id===meta.job_id&&(editor?.inserting||!await flushEdits()))return;await api(`/api/jobs/${meta.job_id}`,{method:"DELETE"});if(selected?.job_id===meta.job_id)resetWorkspace({deleted:true});await history();}catch(e){message(e.message);}};row.append(del);}
    $("history").append(row);
  }
  historyOffset=offset+result.items.length;$("more").hidden=historyOffset>=result.total;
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
  return new Promise((resolve,reject)=>{xhr=new XMLHttpRequest();xhr.open("PUT",`/api/jobs/${id}/media`);xhr.setRequestHeader("Content-Type","application/octet-stream");xhr.setRequestHeader("X-CSRF-Token",csrf);xhr.upload.onprogress=e=>{if(selected?.job_id===id&&e.lengthComputable){$("progress").value=e.loaded/e.total*100;$("timing").textContent=`上傳 ${Math.round(e.loaded/e.total*100)}%（與轉錄進度分開）`;}};xhr.onload=()=>{if(xhr.status>=200&&xhr.status<300)resolve();else{let text="上傳失敗";try{text=JSON.parse(xhr.responseText).message;}catch{}reject(new Error(text));}};xhr.onerror=()=>reject(new Error("上傳連線中斷。"));xhr.onabort=()=>reject(new Error("上傳已中止。"));xhr.send(file);});
}
$("continueJob").onclick=()=>{
  if(!canContinue())return;
  const pick=$("continueFile");pick.value="";pick.click();
};
$("continueFile").onchange=async()=>{
  const file=$("continueFile").files[0];
  if(!file||!canContinue())return;
  const target=selected;message();
  if(file.size!==target.request.expected_bytes){message(`檔案大小與原任務不同，請選擇原始檔「${target.request.source_name}」。`);return;}
  const model=$("model").value||target.request.model,threads=Number($("threads").value)||target.request.cpu_threads;
  const ticket=generation;
  if(!await confirmAction({title:"從已保存位置續跑",body:`將從 ${time(target.last_position_sec)} 續跑「${target.request.title||target.request.source_name}」。
使用目前左側設定：模型 ${model}、${threads} 執行緒、裝置 ${$("device").value||"auto"}。
接縫附近可能漏句或重複，完成後請回聽確認。`,confirmText:"開始續跑"}))return;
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
  const others=owner&&owner!==nickname()?`這是 ${owner} 送出的任務。\n`:"";
  const queued=selected.status==="queued";
  if(!await confirmAction({title:queued?"取消排隊":"取消轉錄",body:`${others}${queued?"取消排隊？檔案會刪除，需要時請重新送出。":"取消這次轉錄？\n已轉出的文字會保留，之後可從已保存位置續跑。"}`,confirmText:queued?"取消排隊":"取消轉錄",danger:true}))return;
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
  const text=`狀態：${labels[selected.status]}${selected.status!=="completed"?"（不完整）":""}\n`+editedRows().map(r=>`[${Number.isFinite(r.start_sec)?time(r.start_sec):"時間未設定"}] ${r.text}`).join("\n");
  if(await copyText(text)){
    if(ticket===generation)inform("逐字稿已複製。");
  }else{
    if(ticket!==generation)return;
    message("無法自動複製，請選取預覽文字後按 Ctrl+C。");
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
    const response=await fetch(`/api/jobs/${selected.job_id}/export?format=${button.dataset.format}&variant=${button.dataset.variant||"display"}`);
    if(!response.ok)throw new Error((await response.json()).message);
    const url=URL.createObjectURL(await response.blob());
    const link=document.createElement("a");link.href=url;
    const encoded=response.headers.get("Content-Disposition")?.split("filename*=UTF-8''")[1];
    link.download=encoded?decodeURIComponent(encoded):`逐字稿.${button.dataset.format}`;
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
  $("searchCount").textContent=query?(search.matches.length?`${search.matches.length} 筆`:"沒有符合"):"";
  $("searchPrev").disabled=$("searchNext").disabled=!search.matches.length;
}
function stepSearch(step){
  if(!search.matches.length)return;
  setClass(search.matches[search.index],"current-match",false);
  search.index=(search.index+step+search.matches.length)%search.matches.length;
  const node=search.matches[search.index];setClass(node,"current-match",true);
  node.scrollIntoView?.({block:"center"});
  $("searchCount").textContent=`${search.index+1} / ${search.matches.length} 筆`;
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
$("file").onchange=()=>{const file=$("file").files[0];if(file){$("fileInfo").textContent=`${file.name} · ${(file.size/1024**2).toFixed(1)} MiB`;setClass($("dropzone"),"has-file",true);}};
const zone=$("dropzone");zone.ondragover=e=>{e.preventDefault();zone.classList.add("over");};zone.ondragleave=()=>zone.classList.remove("over");zone.ondrop=e=>{e.preventDefault();if($("file").disabled)return;zone.classList.remove("over");if(e.dataTransfer.files.length!==1){message("請一次選擇一個檔案。");return;}$("file").files=e.dataTransfer.files;$("file").onchange();};
let cpuSlowModels=new Set();
function updateModelWarning(){
  const model=$("model").value,device=$("device").value||"auto";
  $("modelWarning").textContent=!cpuSlowModels.has(model)||device==="cuda"?"":
    device==="cpu"?`${model} 在 CPU 上會非常慢（可能數倍於錄音長度），建議改用 NVIDIA GPU。`:
    `${model} 若找不到可用 GPU 而以 CPU 執行，會非常慢（可能數倍於錄音長度）。`;
}
$("nickname").onchange=()=>stored(nicknameKey,String($("nickname").value||"").trim());
$("model").onchange=updateModelWarning;$("device").onchange=updateModelWarning;
function durationText(seconds){ return seconds%3600===0?`${seconds/3600} 小時`:`${Math.round(seconds/60)} 分鐘`; }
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
  $("durationLimit").textContent=durationText(config.max_duration_sec);
  const models=await api("/api/models");$("model").replaceChildren();
  cpuSlowModels=new Set(models.filter(m=>m.cpu_slow).map(m=>m.name));
  for(const model of models){const option=document.createElement("option");option.value=model.name;option.textContent=`${model.name} · ${model.ready?"已準備":"未準備"}`;option.disabled=!model.ready;$("model").append(option);}
  modelsReady=models.some(m=>m.ready);if(models.find(m=>m.name==="small").ready)$("model").value="small";
  $("modelHelp").textContent=modelsReady?"small 為預設；medium／large-v3-turbo／breeze-asr-25 請先以短片段比較品質、耗時與記憶體。breeze-asr-25 針對台灣華語與中英夾雜。":"尚無可用模型。請先依 README 執行 prepare_models.py，再重新整理頁面。";
  updateModelWarning();
  await history();await restoreWorkspace(ticket);updateButtons();
  setInterval(refreshActive,2000);
  document.addEventListener?.("visibilitychange",()=>{if(!document.hidden)refreshActive();});
}
init().catch(e=>message(e.message));
