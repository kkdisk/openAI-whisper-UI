"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

function setup({stored=null,blocked=false,css=undefined,lang=undefined}={}){
  const elements = new Map();
  const values = new Map(stored===null?[]:[["local-transcript.workspace-cleared",stored]]);
  const node = () => ({disabled:false,dataset:{},children:[],replaceChildren(...items){this.children=items;},append(...items){this.children.push(...items);},insertBefore(item,next){this.children.splice(this.children.indexOf(next),0,item);},setAttribute(){},removeAttribute(){},focus(){this.focused=true;}});
  const exports = [{format:"md"},{format:"txt"},{format:"txt",variant:"raw"},{format:"srt"}].map(dataset=>Object.assign(node(),{dataset}));
  const document = {
    documentElement:{lang:"zh-Hant"},
    getElementById(id){if(!elements.has(id))elements.set(id,node());return elements.get(id);},
    querySelectorAll(sel){return sel==="[data-format]"?exports:[];},
    createElement:node,
  };
  // Bootstrap remains pending; tests drive the actual UI functions with controlled responses.
  const context = vm.createContext({document, CSS:css, Intl, fetch:()=>new Promise(()=>{}), setTimeout, clearTimeout, setInterval:()=>0});
  Object.defineProperty(context,"sessionStorage",{get(){
    if(blocked)throw new Error("storage blocked");
    return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
  }});
  vm.runInContext(fs.readFileSync(path.join(__dirname,"../app/static/i18n.js"),"utf8"),context);
  if(lang)context.I18N.setLang(lang,{persist:false});
  vm.runInContext(fs.readFileSync(path.join(__dirname,"../app/static/app.js"),"utf8"),context);
  const evaluate = code => vm.runInContext(code,context);
  return {elements, evaluate, context, values, exports};
}

test("viewing history still releases the completed background slot without replacing preview",async()=>{
  const {elements,evaluate} = setup();
  await evaluate(`
    modelsReady=true;active="A";
    var closed=false;
    stream={close(){closed=true;}};
    var completed={job_id:"B",status:"completed",request:{title:"History B"},
      duration_sec:1,last_position_sec:1,elapsed_sec:1,warnings:[]};
    api=async path=>path.endsWith("/segments?after_id=0")?[]:completed;
    selectJob("B");
  `);
  assert.equal(evaluate("closed"),true);
  assert.equal(elements.get("start").disabled,false);
  assert.equal(elements.get("startLabel").textContent,"加入排隊");
  await evaluate(`
    api=async()=>({active_id:null,items:[],total:0});
    refreshActive();
  `);
  assert.equal(elements.get("startLabel").textContent,"開始轉錄");
  assert.equal(evaluate("selected.job_id"),"B");
  assert.equal(elements.get("jobTitle").textContent,"History B");
});

test("stale activity response cannot replace a newer task",async()=>{
  const {evaluate} = setup();
  evaluate(`
    modelsReady=true;active="A";
    var release;
    api=()=>new Promise(resolve=>{release=resolve;});
    var waiting=refreshActive();
    active="C";
    release({active_id:null});
  `);
  await evaluate("waiting");
  assert.equal(evaluate("active"),"C");
});

test("temporary network failure keeps the slot and permits another poll",async()=>{
  const {evaluate} = setup();
  await evaluate(`
    active="A";api=async()=>{throw new Error("offline");};refreshActive();
  `);
  assert.equal(evaluate("active"),"A");
  assert.equal(evaluate("activePollPending"),false);
  await evaluate(`api=async()=>({active_id:null,items:[],total:0});refreshActive();`);
  assert.equal(evaluate("active"),null);
});

test("new transcription sends mixed language and context selection",async()=>{
  const {elements,evaluate} = setup();
  evaluate(`
    $("file").files=[{name:"meeting.wav",size:3}];
    $("language").value="mixed";$("previousContext").checked=false;
    $("threads").value="8";$("model").value="large-v3-turbo";
    $("device").value="cuda";$("computeType").value="float16";
    $("deviceIndex").value="1";
    var submitted;
    api=async(path,options)=>{
      if(options?.method==="POST"){
        submitted=JSON.parse(options.body);
        throw new Error("Stop before upload in this isolated test");
      }
      return {active_id:null,items:[],total:0};
    };
  `);
  await elements.get("form").onsubmit({preventDefault(){}});
  assert.equal(evaluate("submitted.language"),"mixed");
  assert.equal(evaluate("submitted.condition_on_previous_text"),false);
  assert.equal(evaluate("submitted.model"),"large-v3-turbo");
  assert.equal(evaluate("submitted.device"),"cuda");
  assert.equal(evaluate("submitted.compute_type"),"float16");
  assert.equal(evaluate("submitted.device_index"),1);
});

function seedCompleted(evaluate,status="completed"){
  evaluate(`
    var saved={job_id:"A",status:${JSON.stringify(status)},request:{title:"Meeting A"},
      duration_sec:100,last_position_sec:90,elapsed_sec:30,warnings:[]};
    modelsReady=true;showMeta(saved);
    append({segment_id:1,start_sec:0,end_sec:1,text:"API GLT-123"});
  `);
}

for(const status of ["completed","failed","cancelled","interrupted"]){
  test(`clearing ${status} resets only the workspace without backend mutations`,()=>{
    const {elements,evaluate,values,exports}=setup();seedCompleted(evaluate,status);
    evaluate(`
      $("file").files=[{name:"keep.wav"}];$("title").value="Keep title";
      $("terms").value="GLT-123";message("Old warning");
      pendingRows.set(99,{segment_id:99,text:"pending"});
      var closed=0,requests=[];stream={close(){closed++;}};
      api=(...args)=>{requests.push(args);throw new Error("clear must not call APIs");};
    `);
    assert.equal(elements.get("clearWorkspace").disabled,false);
    assert.equal(evaluate("clearWorkspace()"),true);
    assert.equal(evaluate("selected"),null);assert.equal(evaluate("active"),null);
    assert.equal(evaluate("rows.length+pendingRows.size+lastId"),0);
    assert.equal(evaluate("closed"),1);assert.equal(evaluate("stream"),null);
    assert.equal(evaluate("requests.length"),0);
    assert.equal(elements.get("jobTitle").textContent,"逐字稿");
    assert.equal(elements.get("progress").value,0);
    assert.equal(elements.get("message").textContent,"");
    assert.match(elements.get("status").textContent,/歷史/);
    assert.equal(elements.get("copy").disabled,true);
    assert(exports.every(button=>button.disabled));
    assert.equal(elements.get("clearWorkspace").disabled,true);
    assert.equal(elements.get("transcript").focused,true);
    assert.equal(elements.get("file").files[0].name,"keep.wav");
    assert.equal(elements.get("title").value,"Keep title");
    assert.equal(elements.get("terms").value,"GLT-123");
    assert.equal(values.get("local-transcript.workspace-cleared"),"1");
  });
}

test("empty, active, uploading and submission states cannot be cleared",()=>{
  const {elements,evaluate}=setup();
  evaluate("updateButtons()");assert.equal(elements.get("clearWorkspace").disabled,true);
  assert.equal(evaluate("clearWorkspace()"),false);
  for(const status of ["uploading","validating","loading_model","decoding","transcribing","cancelling"]){
    evaluate("active=null");seedCompleted(evaluate,status);
    assert.equal(elements.get("clearWorkspace").disabled,true);
    assert.equal(evaluate("clearWorkspace()"),false);
    assert.equal(evaluate("selected.status"),status);
  }
  evaluate("active=null");seedCompleted(evaluate);
  evaluate("active='other';updateButtons()");
  assert.equal(elements.get("clearWorkspace").disabled,false,"其他任務執行中仍可清除");
  for(const condition of ["submitting=true","xhr={}"]){
    evaluate(`active=null;submitting=false;xhr=null;${condition};updateButtons()`);
    assert.equal(elements.get("clearWorkspace").disabled,true);
    assert.equal(evaluate("clearWorkspace()"),false);
  }
});

test("a delayed segment page cannot fill a cleared workspace",async()=>{
  const {evaluate}=setup();seedCompleted(evaluate);
  evaluate(`api=async path=>path.includes('/segments')?new Promise(resolve=>{globalThis.releasePage=resolve;}):saved;
    var loading=selectJob('A');`);
  await evaluate("Promise.resolve()");
  assert.equal(evaluate("typeof releasePage"),"function");
  assert.equal(evaluate("clearWorkspace()"),true);
  evaluate(`releasePage([{segment_id:1,start_sec:0,end_sec:1,text:'late'}])`);
  await evaluate("loading");
  assert.equal(evaluate("selected"),null);assert.equal(evaluate("rows.length"),0);
});

test("late SSE status, segment and terminal events are ignored after clear",async()=>{
  const {evaluate,elements}=setup();
  evaluate(`
    EventSource=class {constructor(){this.handlers={};}addEventListener(name,fn){this.handlers[name]=fn;}close(){this.closed=true;}};
    var running={job_id:'A',status:'transcribing',request:{title:'A'},duration_sec:100,last_position_sec:1,elapsed_sec:1,warnings:[]};
    api=async path=>path.includes('/segments')?[]:running;
  `);
  await evaluate("selectJob('A')");
  evaluate(`var oldStream=stream;oldStream.handlers.status({data:JSON.stringify({...running,status:'completed'})});`);
  assert.equal(evaluate("clearWorkspace()"),true);
  evaluate(`
    oldStream.handlers.status({data:JSON.stringify(running)});
    oldStream.handlers.segment({data:JSON.stringify({segment_id:1,text:'late'})});
    oldStream.handlers.done({data:'{}'});oldStream.onerror({});
  `);
  assert.equal(evaluate("selected"),null);assert.equal(evaluate("active"),null);
  assert.equal(evaluate("rows.length"),0);assert.equal(elements.get("message").textContent,"");
});

test("reload keeps empty intent and opening history restores the saved job",async()=>{
  const {evaluate,values,exports}=setup({stored:"1"});
  evaluate(`api=async()=>{throw new Error('must not fetch latest while cleared');}`);
  await evaluate("restoreWorkspace()");assert.equal(evaluate("selected"),null);
  seedCompleted(evaluate);
  evaluate(`resetWorkspace({cleared:true});api=async path=>path.includes('/segments')?[{segment_id:1,start_sec:0,end_sec:1,text:'saved'}]:saved;`);
  await evaluate("selectJob('A')");
  assert.equal(evaluate("selected.job_id"),"A");assert.equal(evaluate("rows.length"),1);
  assert.equal(values.has("local-transcript.workspace-cleared"),false);
  assert(exports.every(button=>!button.disabled));
});

test("delayed latest result cannot override a manual clear",async()=>{
  const {evaluate}=setup();
  evaluate(`api=()=>new Promise(resolve=>{globalThis.releaseLatest=resolve;});var restoring=restoreWorkspace();`);
  seedCompleted(evaluate);assert.equal(evaluate("clearWorkspace()"),true);
  evaluate("releaseLatest(saved)");await evaluate("restoring");
  assert.equal(evaluate("selected"),null);assert.equal(evaluate("workspaceCleared"),true);
});

test("a delayed bootstrap failure is ignored after manual clear",async()=>{
  const {evaluate,elements}=setup();
  evaluate(`api=()=>new Promise((resolve,reject)=>{globalThis.rejectLatest=reject;});var restoring=restoreWorkspace();`);
  seedCompleted(evaluate);assert.equal(evaluate("clearWorkspace()"),true);
  evaluate("rejectLatest(new Error('stale bootstrap error'))");await evaluate("restoring");
  assert.equal(elements.get("message").textContent,"");
});

test("blocked storage still clears the page and a new load uses normal restoration",async()=>{
  const first=setup({blocked:true});seedCompleted(first.evaluate);
  assert.equal(first.evaluate("clearWorkspace()"),true);
  assert.equal(first.evaluate("workspaceCleared"),true);
  const reload=setup({blocked:true});seedCompleted(reload.evaluate);
  reload.evaluate(`resetWorkspace();api=async path=>path==='/api/jobs/latest'?{job_id:'A'}:path.includes('/segments')?[]:saved;`);
  await reload.evaluate("restoreWorkspace()");
  assert.equal(reload.evaluate("selected.job_id"),"A");
});

test("clearing is blocked while a new job creation request is pending",async()=>{
  const {elements,evaluate}=setup();seedCompleted(evaluate);
  evaluate(`
    $("file").files=[{name:'next.wav',size:3}];
    api=(path,options)=>options?.method==='POST'?new Promise((resolve,reject)=>{globalThis.rejectCreate=reject;}):Promise.resolve({active_id:null,items:[],total:0});
    var posting=$("form").onsubmit({preventDefault(){}});
  `);
  assert.equal(elements.get("clearWorkspace").disabled,true);
  assert.equal(evaluate("clearWorkspace()"),false);
  evaluate("rejectCreate(new Error('test stopped before upload'))");await evaluate("posting");
  assert.equal(evaluate("submitting"),false);
  assert.equal(elements.get("clearWorkspace").disabled,false);
});

test("late cancellation response cannot restore a cleared job",async()=>{
  const {evaluate,context}=setup();seedCompleted(evaluate,"transcribing");context.confirm=()=>true;
  evaluate(`api=()=>new Promise(resolve=>{globalThis.finishCancel=resolve;});var cancelling=$("cancel").onclick();`);
  await evaluate("Promise.resolve()");
  evaluate(`showMeta({...saved,status:'completed'});`);
  assert.equal(evaluate("clearWorkspace()"),true);
  evaluate("finishCancel({...saved,status:'cancelling'})");await evaluate("cancelling");
  assert.equal(evaluate("selected"),null);assert.equal(evaluate("active"),null);
});

for(const reject of [false,true]){
  test(`late clipboard ${reject?'failure':'success'} cannot write to a cleared view`,async()=>{
    const {evaluate,elements,context}=setup();seedCompleted(evaluate);
    let finish;
    context.navigator={clipboard:{writeText:()=>new Promise((resolve,rejectFn)=>{finish=reject?rejectFn:resolve;})}};
    const writing=elements.get("copy").onclick();
    assert.equal(evaluate("clearWorkspace()"),true);finish();await writing;
    assert.equal(elements.get("message").textContent,"");
    assert.equal(elements.get("info").textContent,"");
  });
}

test("late export error does not refill the cleared warning area",async()=>{
  const {evaluate,elements,exports,context}=setup();seedCompleted(evaluate);
  let finish;
  context.fetch=()=>new Promise(resolve=>{finish=resolve;});
  const downloading=exports[0].onclick();
  assert.equal(evaluate("clearWorkspace()"),true);
  finish({ok:false,json:async()=>({message:'late export error'})});await downloading;
  assert.equal(elements.get("message").textContent,"");
});

async function seedEditor(evaluate,status="transcribing",savedRows=[]){
  await evaluate(`
    var meta={job_id:"A",status:${JSON.stringify(status)},request:{title:"Meeting A"},duration_sec:100,last_position_sec:10,elapsed_sec:10,warnings:[]};
    var calls=[];
    api=async(path,options)=>{
      calls.push({path,options});
      if(path.endsWith("/revisions"))return {version:0,rows:${JSON.stringify(savedRows)}};
      if(path.includes("/segments?"))return [{segment_id:1,start_sec:0,end_sec:5,text:"original"}];
      if(path==="/api/jobs?offset=0&limit=50")return {items:[],total:0,active_id:null};
      return meta;
    };
    var handlers={};EventSource=class{addEventListener(name,fn){handlers[name]=fn;}close(){}};
    selectJob("A");
  `);
}

test("stream completion and appended segments preserve the active edit control",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate);
  const input=elements.get("transcript").children[0].children[1].children[0];
  input.value="corrected";input.oninput();
  evaluate(`handlers.segment({data:JSON.stringify({segment_id:2,start_sec:5,end_sec:10,text:"later"})});`);
  await evaluate(`meta={...meta,status:"completed"};handlers.done({data:"{}"});`);
  assert.equal(elements.get("transcript").children[0].children[1].children[0],input);
  assert.equal(input.value,"corrected");
  assert.equal(evaluate("rows.length"),2);
  assert.equal(evaluate("editor.dirty.get('s:1').text"),"corrected");
  evaluate("clearTimeout(editor.timer)");
});

test("edits made during a save are serialized with the returned version",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate);
  const input=elements.get("transcript").children[0].children[1].children[0];
  input.value="first";input.oninput();
  evaluate(`var release;var bodies=[];api=async(path,options)=>{
    bodies.push(JSON.parse(options.body));
    if(bodies.length===1)return new Promise(resolve=>{release=resolve;});
    return {version:2,rows:[]};
  };var writing=flushEdits();`);
  input.value="second";input.oninput();
  evaluate(`release({version:1,rows:[]});`);
  assert.equal(await evaluate("writing"),true);
  assert.equal(evaluate("bodies[0].row.text"),"first");
  assert.equal(evaluate("bodies[1].row.text"),"second");
  assert.equal(evaluate("bodies[1].version"),1);
  assert.equal(evaluate("editor.dirty.size"),0);
  evaluate("clearTimeout(editor.timer)");
});

test("save failure blocks navigation and clearing until successful retry",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate,"completed");
  const input=elements.get("transcript").children[0].children[1].children[0];
  input.value="keep me";input.oninput();
  evaluate(`api=async()=>{throw new Error("disk full");};`);
  assert.equal(await evaluate("selectJob('B')"),false);
  assert.equal(evaluate("selected.job_id"),"A");
  assert.equal(evaluate("clearWorkspace()"),false);
  assert.equal(input.value,"keep me");
  assert.match(elements.get("saveStatus").textContent,/disk full/);
  await evaluate(`api=async()=>({version:1,rows:[]});flushEdits();`);
  assert.equal(evaluate("editor.dirty.size"),0);
  assert.equal(evaluate("clearWorkspace()"),true);
});

test("restored edits, inserted rows and deletion agree with copied content",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate,"completed",[
    {key:"u:abc",anchor:0,text:"intro",deleted:false,start_sec:null,end_sec:null},
    {key:"s:1",anchor:0,text:"corrected",deleted:true},
  ]);
  assert.equal(elements.get("transcript").children.length,2);
  assert.equal(evaluate("editedRows().length"),1);
  assert.equal(evaluate("editedRows()[0].text"),"intro");
  const source=elements.get("transcript").children[1].children[1];
  assert.equal(source.children[0].disabled,true);
  source.children[1].children[0].onclick();
  assert.equal(evaluate("editedRows()[1].text"),"corrected");
  source.children[1].children[1].onclick();
  assert.equal(evaluate("editedRows()[1].text"),"original");
  evaluate("clearTimeout(editor.timer)");
});

test("inserting before an existing segment retains source order and later appends",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate,"completed");
  await evaluate(`api=async(path,options)=>({version:1,rows:[{...JSON.parse(options.body).row,key:"u:new"}]});insertSentence(0);`);
  assert.equal(elements.get("transcript").children[0].dataset.key,"u:new");
  assert.equal(evaluate("editedRows().length"),2);
  evaluate(`append({segment_id:2,start_sec:5,end_sec:10,text:"later"});`);
  assert.equal(elements.get("transcript").children.length,3);
});

test("revision load failure blocks corrected export but still permits the raw backup",async()=>{
  const {evaluate,exports,context}=setup();
  await evaluate(`
    api=async path=>{
      if(path.endsWith("/revisions"))throw new Error("revision corrupt");
      return {job_id:"A",status:"completed",request:{title:"A"},warnings:[]};
    };selectJob("A");
  `);
  let fetched=[];
  context.fetch=async path=>{fetched.push(path);return {ok:false,json:async()=>({message:"test stops before download"})};};
  await exports[0].onclick();
  assert.equal(fetched.length,0);
  await exports[2].onclick();
  assert.equal(fetched.length,1);
  assert.match(fetched[0],/variant=raw/);
});

test("raw backup bypasses failed or pending revision writes and retains local edits",async()=>{
  const {evaluate,exports,context}=setup();await seedEditor(evaluate,"completed");
  evaluate(`
    editor.dirty.set("s:1",{key:"s:1",text:"keep local edit"});
    api=async()=>{throw new Error("revision conflict");};
  `);
  const fetched=[];
  context.fetch=async path=>{fetched.push(path);return {ok:false,json:async()=>({message:"test stops before download"})};};
  await exports[0].onclick();
  assert.equal(fetched.length,0);
  assert.match(evaluate("editor.error"),/revision conflict/);
  await exports[2].onclick();
  assert.equal(fetched.length,1);
  assert.match(fetched[0],/variant=raw/);
  evaluate(`editor.saving=new Promise(()=>{});editor.inserting=true;`);
  await exports[2].onclick();
  assert.equal(fetched.length,2);
  assert.equal(evaluate("editor.dirty.get('s:1').text"),"keep local edit");
  assert.match(evaluate("editor.error"),/revision conflict/);
});

test("pause waits for acknowledgement, resumes separately and does not wait for edit saves",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate);
  evaluate(`
    editor.dirty.set("s:1",{key:"s:1",text:"unsaved"});
    var controlCalls=[];
    api=async(path,options)=>{
      controlCalls.push(path);
      return {...selected,control_seq:1,execution_state:"pause_requested"};
    };
  `);
  await elements.get("pauseResume").onclick();
  assert.equal(evaluate("controlCalls[0]"),"/api/jobs/A/pause");
  assert.equal(evaluate("controlCalls.length"),1);
  assert.equal(elements.get("pauseResume").disabled,true);
  evaluate(`showMeta({...selected,execution_state:"paused",paused_sec:20,active_elapsed_sec:10});`);
  assert.equal(elements.get("pauseResume").textContent,"繼續轉錄");
  assert.equal(elements.get("pauseResume").disabled,false);
  assert.equal(elements.get("cancel").disabled,false);
  assert.match(elements.get("status").textContent,/已暫停/);
  assert.match(elements.get("timing").textContent,/暫停估算/);
  await evaluate(`api=async(path)=>{controlCalls.push(path);return {...selected,control_seq:2,execution_state:"resume_requested"};};$("pauseResume").onclick();`);
  assert.equal(evaluate("controlCalls[1]"),"/api/jobs/A/resume");
  assert.equal(evaluate("editor.dirty.size"),1);
});

test("late HTTP and SSE snapshots cannot regress pause acknowledgements or terminal state",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate);
  evaluate(`var release;api=()=>new Promise(resolve=>{release=resolve;});var requestControl=$("pauseResume").onclick();`);
  evaluate(`showMeta({...selected,control_seq:1,execution_state:"paused"});release({...selected,execution_state:"pause_requested"});`);
  await evaluate("requestControl");
  assert.equal(evaluate("selected.execution_state"),"paused");
  evaluate(`showMeta({...selected,control_seq:0,execution_state:"running"});`);
  assert.equal(evaluate("selected.execution_state"),"paused");
  evaluate(`showMeta({...selected,status:"completed"});showMeta({...selected,status:"transcribing",execution_state:"pause_requested"});`);
  assert.equal(evaluate("selected.status"),"completed");
  assert.equal(elements.get("pauseResume").disabled,true);
});

test("pause restores on history load and is disabled outside transcription",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate,"completed");
  for(const status of ["uploading","loading_model","decoding","cancelling","completed"]){
    evaluate(`selected=null;showMeta({...meta,status:${JSON.stringify(status)}});`);
    assert.equal(elements.get("pauseResume").disabled,true);
  }
  evaluate(`selected=null;showMeta({...meta,status:"transcribing",execution_state:"paused",control_seq:1});`);
  assert.equal(elements.get("pauseResume").textContent,"繼續轉錄");
  assert.equal(elements.get("pauseResume").disabled,false);
  evaluate(`showMeta({...selected,control_seq:2,execution_state:"resume_requested",control_wait_sec:16});`);
  assert.match(elements.get("pauseHint").textContent,/仍在等待/);
});

test("continue is offered only for unfinished terminal jobs with saved segments",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate,"cancelled");
  const show=patch=>evaluate(`selected=null;active=null;showMeta({...meta,segment_count:3,...${JSON.stringify(patch)}});`);
  show({});
  assert.equal(elements.get("continueJob").hidden,false);
  assert.equal(elements.get("continueJob").disabled,false);
  assert.match(elements.get("pauseHint").textContent,/續跑/);
  for(const patch of [{status:"completed"},{segment_count:0},{status:"transcribing"}]){
    show(patch);assert.equal(elements.get("continueJob").disabled,true,JSON.stringify(patch));
  }
  show({last_position_sec:99.8});
  assert.equal(elements.get("continueJob").disabled,true);
  show({status:"interrupted"});
  evaluate(`active="B";updateButtons();`);
  assert.equal(elements.get("continueJob").disabled,false,"其他任務執行中可續跑並排隊");
  evaluate(`xhr={};updateButtons();`);
  assert.equal(elements.get("continueJob").disabled,true,"本頁上傳中不可再送出");
});

test("continue checks size, posts current settings and uploads to the same job",async()=>{
  const {evaluate,elements,context}=setup();await seedEditor(evaluate,"cancelled");
  evaluate(`selected=null;active=null;meta={...meta,segment_count:3,request:{title:"Meeting A",source_name:"a.m4a",expected_bytes:5,model:"small",cpu_threads:4}};showMeta(meta);
    $("model").value="medium";$("threads").value="8";$("device").value="cpu";
    var uploads=[];uploadMedia=async(id,file)=>{uploads.push([id,file.size]);};`);
  let confirms=0;context.confirm=()=>{confirms++;return true;};
  elements.get("continueFile").files=[{size:4}];
  await elements.get("continueFile").onchange();
  assert.match(elements.get("message").textContent,/大小與原任務不同/);
  assert.equal(confirms,0);
  assert.equal(evaluate("calls.some(c=>c.path.endsWith('/continue'))"),false);
  evaluate(`const original=api;api=async(path,options)=>{if(path.endsWith("/continue")){calls.push({path,options});return {...meta,status:"uploading"};}return original(path,options);};`);
  elements.get("continueFile").files=[{size:5}];
  await elements.get("continueFile").onchange();
  assert.equal(confirms,1);
  const body=JSON.parse(evaluate("calls.find(c=>c.path.endsWith('/continue')).options.body"));
  assert.deepEqual(body,{expected_bytes:5,model:"medium",cpu_threads:8,device:"cpu",compute_type:"auto",device_index:0});
  assert.equal(evaluate("JSON.stringify(uploads)"),JSON.stringify([["A",5]]));
  assert.equal(evaluate("submitting"),false);
});

test("declining the continue confirmation sends nothing",async()=>{
  const {evaluate,elements,context}=setup();await seedEditor(evaluate,"failed");
  evaluate(`selected=null;active=null;meta={...meta,segment_count:1,request:{title:"A",source_name:"a.m4a",expected_bytes:5}};showMeta(meta);`);
  context.confirm=()=>false;
  elements.get("continueFile").files=[{size:5}];
  await elements.get("continueFile").onchange();
  assert.equal(evaluate("calls.some(c=>c.path.endsWith('/continue'))"),false);
  assert.equal(evaluate("submitting"),false);
});

test("remaining time after a continuation uses only this run's progress",()=>{
  const {evaluate,elements}=setup();
  evaluate(`showMeta({job_id:"A",status:"transcribing",execution_state:"running",request:{title:"A"},duration_sec:8000,last_position_sec:2200,active_elapsed_sec:600,elapsed_sec:600,warnings:[],continuations:[{from_sec:2000}]});`);
  // 本次 600 秒處理 200 秒 → 剩 5800 秒需 17400 秒
  assert.match(elements.get("timing").textContent,/剩餘 約 04:50:00/);
  assert.match(elements.get("timingDetail").textContent,/本次續跑耗時/);
});

test("duration limit text follows the server setting",()=>{
  const {evaluate}=setup();
  assert.equal(evaluate("durationText(43200)"),"12 小時");
  assert.equal(evaluate("durationText(10800)"),"3 小時");
  assert.equal(evaluate("durationText(7200+60*30)"),"150 分鐘");
});

test("outside-audio segments start deleted, stay out of copies and can be restored",async()=>{
  const {evaluate}=setup();await seedEditor(evaluate,"transcribing");
  evaluate(`append({segment_id:2,start_sec:5,end_sec:5,text:"幻覺",outside_audio:true});append({segment_id:3,start_sec:5,end_sec:8,text:"接續"});`);
  assert.equal(evaluate("editedRows().map(r=>r.text).join('|')"),"original|接續");
  const box=evaluate("editor.sourceNodes.get(2).children[1]");
  const [input,tools]=box.children;
  assert.equal(input.disabled,true);
  const [remove]=tools.children;
  assert.equal(remove.textContent,"復原刪除");
  assert.match(tools.children[1].textContent,/自動排除/);
  remove.onclick();
  assert.equal(evaluate("editedRows().map(r=>r.text).join('|')"),"original|幻覺|接續");
  assert.equal(evaluate("JSON.stringify(editor.dirty.get('s:2'))"),JSON.stringify({key:"s:2",anchor:0,text:"幻覺",deleted:false,start_sec:null,end_sec:null}));
});

test("warnings are summarized in plain language with positions",async()=>{
  const {evaluate}=setup();await seedEditor(evaluate,"transcribing");
  evaluate(`append({segment_id:2,start_sec:5023.47,end_sec:5023.47,text:"x",outside_audio:true});append({segment_id:3,start_sec:5023.47,end_sec:5023.47,text:"y",outside_audio:true});`);
  const text=evaluate(`warningSummary(["timestamp_adjusted@1:582.59-583.59","timestamp_adjusted@2:t=5023.47-5030.00","timestamp_adjusted@3:584.59-600.59","boundary_forced@3487.1","something_else"])`);
  assert.match(text,/有 3 段時間超出區塊/);
  assert.match(text,/其中 2 段無對應音訊，已自動排除/);
  assert.match(text,/01:23:43/);
  assert.match(text,/1 處在連續說話中強制切塊：00:58:07/);
  assert.match(text,/something_else/);
  assert.doesNotMatch(text,/timestamp_adjusted/);
});

test("cut checks are summarized and only disagreements are shown in the transcript",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate);
  evaluate(`append({segment_id:2,start_sec:5,end_sec:10,text:"duplicate"});append({segment_id:3,start_sec:10,end_sec:12,text:"after"});`);
  const checks=`[{cut_sec:8,start_sec:0,end_sec:10,segment_ids:[1,2],agree:false,score:0.42,raw_text:"fixed",text:"fixed"},{cut_sec:600,start_sec:590,end_sec:605,segment_ids:[3],agree:true,score:1,raw_text:"a",text:"a"}]`;
  const summary=evaluate(`warningSummary([],${checks})`);
  assert.match(summary,/切點自動核對：1 個一致；1 個不一致：00:00:08（不一致）/);
  assert.match(evaluate(`warningSummary([],[{cut_sec:8,agree:false,reasons:["generated","repeated"],score:0.5}])`),/00:00:08（可能有生成或錯置的文字、可能重複）/);
  evaluate(`showMeta({...meta,cut_checks:${checks}});showMeta({...meta,cut_checks:${checks}});`);
  const children=elements.get("transcript").children;
  const notes=children.filter(node=>node.className==="segment cut-check");
  assert.equal(notes.length,1,"agreeing check is not shown and the note mounts once");
  // 附在核對範圍最後一段（第 2 段）之後、第 3 段之前。
  assert.equal(children.indexOf(notes[0]),2);
  const [stamp,body]=notes[0].children;
  assert.equal(stamp.textContent,"切點 00:00:08");
  assert.match(body.children[0].textContent,/相符 42%/);
  assert.equal(body.children[1].textContent,"fixed");
  assert.equal(body.children[2].children[0].textContent,"採用核對版本");
});

test("adopting a cut check deletes the covered segments and inserts the checked text",async()=>{
  const {evaluate}=setup();await seedEditor(evaluate);
  evaluate(`append({segment_id:2,start_sec:5,end_sec:10,text:"duplicate"});`);
  await evaluate(`
    var bodies=[];var reloaded=0;var version=0;
    confirm=()=>true;
    selectJob=async()=>{reloaded++;};
    api=async(path,options)=>{bodies.push(JSON.parse(options.body));return {version:++version,rows:[]};};
    adoptCutCheck({cut_sec:8,start_sec:0,end_sec:10,segment_ids:[1,2],agree:false,score:0.4,raw_text:"fixed",text:"fixed"});
  `);
  const bodies=evaluate("JSON.stringify(bodies)");
  assert.deepEqual(JSON.parse(bodies),[
    {version:0,row:{key:"s:1",anchor:0,text:"original",deleted:true,start_sec:null,end_sec:null}},
    {version:1,row:{key:"s:2",anchor:0,text:"duplicate",deleted:true,start_sec:null,end_sec:null}},
    {version:2,row:{key:"new",anchor:0,text:"fixed",deleted:false,start_sec:0,end_sec:10}},
  ]);
  assert.equal(evaluate("reloaded"),1);
});

test("a failed adoption reloads what was saved and reports the failure",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate);
  await evaluate(`
    var calls=0;var reloaded=0;
    confirm=()=>true;
    selectJob=async()=>{reloaded++;};
    api=async()=>{if(++calls===2)throw new Error("disk");return {version:calls,rows:[]};};
    adoptCutCheck({cut_sec:8,start_sec:0,end_sec:10,segment_ids:[1],agree:false,score:0.4,raw_text:"fixed",text:"fixed"});
  `);
  assert.equal(evaluate("reloaded"),1);
  assert.match(elements.get("message").textContent,/採用核對版本未完成：disk/);
});

test("cpu-slow model warns unless the GPU is explicitly chosen",()=>{
  const {evaluate} = setup();
  evaluate(`cpuSlowModels=new Set(["breeze-asr-25"]);`);
  const warn=(model,device)=>evaluate(`$("model").value=${JSON.stringify(model)};$("device").value=${JSON.stringify(device)};$("device").onchange();$("modelWarning").textContent`);
  assert.match(warn("breeze-asr-25","cpu"),/CPU 上會非常慢/);
  assert.match(warn("breeze-asr-25","auto"),/找不到可用 GPU/);
  assert.equal(warn("breeze-asr-25","cuda"),"");
  assert.equal(warn("small","cpu"),"");
});

test("cancelling asks for confirmation and sends nothing when declined",async()=>{
  const {evaluate,context}=setup();seedCompleted(evaluate,"transcribing");
  let asked=0;context.confirm=()=>{asked++;return false;};
  evaluate(`var cancelCalls=0;api=async()=>{cancelCalls++;return saved;};`);
  await evaluate(`$("cancel").onclick()`);
  assert.equal(asked,1);assert.equal(evaluate("cancelCalls"),0);
});

test("status shows percent, device details move to chips and the details panel",()=>{
  const {evaluate,elements}=setup();
  evaluate(`showMeta({job_id:"A",status:"transcribing",execution_state:"running",request:{title:"A",device:"auto"},actual_device:"cpu",compute_type:"int8_float32",fallback_reason:"cuda_unavailable",duration_sec:200,last_position_sec:122,elapsed_sec:30,warnings:[]});`);
  assert.equal(elements.get("status").textContent,"轉錄中 · 61%");
  assert.match(elements.get("runInfo").textContent,/回退原因：cuda_unavailable/);
  assert.deepEqual(elements.get("runChips").children.map(c=>c.className),["chip","chip warn"]);
  assert.equal(elements.get("pauseHint").textContent,"");
  assert.match(elements.get("pauseResume").title,/等待目前推論完成/);
});

test("partial results demote the MD download and say where they stop",()=>{
  const {evaluate,elements,exports}=setup();
  evaluate(`modelsReady=true;showMeta({job_id:"A",status:"transcribing",request:{title:"A"},duration_sec:200,last_position_sec:65,elapsed_sec:5,warnings:[]});`);
  assert.equal(exports[0].className,"secondary");
  assert.match(elements.get("exportNote").textContent,/只到 00:01:05/);
  assert.equal(elements.get("start").disabled,false);
  assert.equal(elements.get("formFields").disabled,false);
  assert.equal(elements.get("startLabel").textContent,"加入排隊");
  evaluate(`xhr={};updateButtons();`);
  assert.equal(elements.get("start").disabled,true,"本頁上傳中鎖定");
  assert.equal(elements.get("formFields").disabled,true);
  assert.equal(elements.get("startLabel").textContent,"上傳中…");
  evaluate(`xhr=null;showMeta({...selected,status:"completed"});`);
  assert.equal(exports[0].className,"");
  assert.equal(elements.get("startLabel").textContent,"開始轉錄");
  assert.match(elements.get("info").textContent,/轉錄完成/);
  assert.equal(elements.get("message").textContent,"","成功訊息不放在警示區");
});

test("warnings become a short notice with jump targets and marked segments",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate,"transcribing");
  evaluate(`append({segment_id:2,start_sec:5,end_sec:5,text:"x",outside_audio:true});append({segment_id:3,start_sec:9,end_sec:12,text:"y"});`);
  evaluate(`showMeta({...meta,warnings:["timestamp_adjusted@2:5-6","timestamp_adjusted@3:9-12","boundary_forced@10"]});`);
  assert.equal(elements.get("notice").hidden,false);
  assert.match(elements.get("noticeTitle").textContent,/1 處疑似模型生成，已排除・1 處時間已調整・1 處連續說話中強制切塊/);
  assert.deepEqual(elements.get("noticeChips").children.map(c=>c.textContent),["00:00:05","00:00:09","00:00:10"]);
  assert.match(evaluate("editor.sourceNodes.get(2).className"),/needs-review/);
  assert.match(elements.get("noticeText").textContent,/有 2 段時間超出區塊/);
  assert.equal(elements.get("message").textContent,"");
  evaluate(`showMeta({...meta,warnings:[]});`);
  assert.equal(elements.get("notice").hidden,true);
  assert.doesNotMatch(evaluate("editor.sourceNodes.get(2).className"),/needs-review/);
});

test("review chips at the same time are merged and cycle through their segments",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate,"transcribing");
  evaluate(`for(const id of [2,3,4])append({segment_id:id,start_sec:5,end_sec:5,text:"x"+id,outside_audio:true});append({segment_id:5,start_sec:9,end_sec:12,text:"y"});`);
  evaluate(`var jumps=[];jumpToTarget=t=>jumps.push(t.id);showMeta({...meta,warnings:["timestamp_adjusted@2:t=5-6","timestamp_adjusted@3:t=5-6","timestamp_adjusted@4:t=5-6","timestamp_adjusted@5:t=9-12"]});`);
  const chips=elements.get("noticeChips").children;
  assert.deepEqual(chips.map(c=>c.textContent),["00:00:05 ×3","00:00:09"]);
  assert.match(chips[0].title,/3 處：疑似模型生成，已排除/);
  for(let n=0;n<4;n++)chips[0].onclick();
  assert.equal(evaluate("jumps.join()"),"2,3,4,2");
});

test("more than twelve review times leave a count of the remaining segments",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate,"transcribing");
  evaluate(`for(let id=2;id<=16;id++)append({segment_id:id,start_sec:id*10,end_sec:id*10+1,text:"t"+id});`);
  evaluate(`showMeta({...meta,warnings:[...Array.from({length:15},(_,i)=>"timestamp_adjusted@"+(i+2)+":t=0-1"),"timestamp_adjusted@16:t=0-1"]});`);
  const chips=elements.get("noticeChips").children;
  assert.equal(chips.length,13);
  assert.equal(chips[12].textContent,"另 4 處");
});

test("restore appears only after a sentence differs from the original",async()=>{
  const {evaluate,elements}=setup();await seedEditor(evaluate);
  const box=elements.get("transcript").children[0].children[1];
  const [input,tools]=box.children,restore=tools.children[1];
  assert.equal(restore.hidden,true);
  input.value="changed";input.oninput();
  assert.equal(restore.hidden,false);assert.match(box.className,/edited/);
  restore.onclick();
  assert.equal(restore.hidden,true);assert.doesNotMatch(box.className,/edited/);
  evaluate("clearTimeout(editor.timer)");
});

test("logout appears only for devices that signed in over the home network",async()=>{
  for(const can_logout of [true,false]){
    const {evaluate,elements}=setup();
    await evaluate(`api=async path=>path==="/api/session"?{csrf:"x",can_logout:${can_logout},max_duration_sec:3600}:
      path==="/api/models"?[{name:"small",ready:true}]:path==="/api/jobs/latest"?null:{items:[],total:0,active_id:null};
      init();`);
    assert.equal(elements.get("logoutForm").hidden,!can_logout);
  }
});

test("a queued job shows its position and that it will start by itself",()=>{
  const {evaluate,elements,exports}=setup();
  evaluate(`modelsReady=true;showMeta({job_id:"Q",status:"queued",queue_position:2,request:{title:"Q",submitted_by:"媽媽"},duration_sec:null,last_position_sec:0,elapsed_sec:0,warnings:[]});`);
  assert.equal(elements.get("status").textContent,"排隊中 · 第 2 位");
  assert.equal(elements.get("progress").value,0);
  assert.match(elements.get("timing").textContent,/自動開始/);
  assert.equal(elements.get("cancel").disabled,false,"排隊中可取消");
  assert.equal(elements.get("pauseResume").disabled,true);
  assert.deepEqual(elements.get("runChips").children.map(c=>c.textContent),["送出：媽媽"],"排隊中不顯示裝置");
  assert(exports.every(button=>button.disabled),"排隊中沒有內容可下載");
  assert.match(elements.get("exportNote").textContent,/排隊中/);
});

test("the start area says who is transcribing, how long is left and how many wait",async()=>{
  const {evaluate,elements}=setup();
  await evaluate(`modelsReady=true;
    api=async()=>({active_id:"R",queue:["Q1","Q2"],items:[],total:0,running:{job_id:"R",status:"transcribing",execution_state:"running",request:{source_name:"dad.mp4",submitted_by:"爸爸"},duration_sec:3600,last_position_sec:600,active_elapsed_sec:300,elapsed_sec:300}});
    refreshActive();`);
  const hint=elements.get("queueHint");
  assert.equal(hint.hidden,false);
  assert.match(hint.textContent,/爸爸的「dad\.mp4」，約剩 25 分鐘；另有 2 個排隊中/);
  assert.equal(elements.get("startLabel").textContent,"加入排隊");
  await evaluate(`api=async()=>({active_id:null,queue:[],items:[],total:0,running:null});refreshActive();`);
  assert.equal(hint.hidden,true);
  assert.equal(elements.get("startLabel").textContent,"開始轉錄");
});

test("nickname is asked only on the home network and sent with the job",async()=>{
  for(const shared of [true,false]){
    const {evaluate,elements,context}=setup();
    const saved=new Map([["local-transcript.nickname","小明"]]);
    context.localStorage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)};
    await evaluate(`api=async path=>path==="/api/session"?{csrf:"x",shared:${shared},max_duration_sec:3600}:
      path==="/api/models"?[{name:"small",ready:true}]:path==="/api/jobs/latest"?null:{items:[],total:0,active_id:null};
      init();`);
    assert.equal(elements.get("nicknameField").hidden,!shared);
    evaluate(`$("file").files=[{name:"a.wav",size:3}];var posted;
      api=async(path,options)=>{if(options?.method==="POST"){posted=JSON.parse(options.body);throw new Error("stop");}return {items:[],total:0,active_id:null};};`);
    await elements.get("form").onsubmit({preventDefault(){}});
    assert.equal(evaluate("posted.submitted_by"),shared?"小明":"");
  }
});

test("reopening the page prefers the job this browser submitted",async()=>{
  const {evaluate,context}=setup();
  context.localStorage={getItem:k=>k==="local-transcript.last-job"?"MINE":null,setItem(){}};
  await evaluate(`var asked=[];selectJob=async id=>{asked.push(id);};
    api=async path=>{asked.push(path);return path==="/api/jobs/latest"?{job_id:"OTHER"}:{job_id:"MINE"};};
    restoreWorkspace();`);
  assert.equal(evaluate("asked.join()"),"/api/jobs/MINE,MINE");
  await evaluate(`asked=[];api=async path=>{asked.push(path);if(path==="/api/jobs/MINE")throw new Error("gone");return {job_id:"OTHER"};};restoreWorkspace();`);
  assert.equal(evaluate("asked.join()"),"/api/jobs/MINE,/api/jobs/latest,OTHER");
  await evaluate(`asked=[];shared=true;restoreWorkspace();`);
  assert.equal(evaluate("asked.join()"),"/api/jobs/MINE","區網模式不自動打開別人的任務");
});

test("Enter and Esc while an input method is composing do not trigger search",()=>{
  const {evaluate,elements}=setup();
  evaluate(`var stepped=0;stepSearch=()=>{stepped++;};search={matches:[{}],index:-1};`);
  let prevented=false;
  elements.get("search").onkeydown({key:"Enter",isComposing:true,preventDefault(){prevented=true;}});
  elements.get("search").onkeydown({key:"Enter",keyCode:229,preventDefault(){prevented=true;}});
  assert.equal(evaluate("stepped"),0);assert.equal(prevented,false);
  elements.get("search").onkeydown({key:"Enter",preventDefault(){prevented=true;}});
  assert.equal(evaluate("stepped"),1);assert.equal(prevented,true);
});

test("copy falls back to a temporary field when the clipboard API is unavailable",async()=>{
  const {evaluate,elements,context}=setup();seedCompleted(evaluate);
  let copied=null;
  context.navigator={};
  evaluate(`document.body={append(node){globalThis.field=node;node.remove=()=>{};node.select=()=>{};}};
    document.execCommand=command=>{globalThis.copiedText=command==="copy"?field.value:null;return true;};`);
  await elements.get("copy").onclick();
  copied=evaluate("copiedText");
  assert.match(copied,/API GLT-123/);
  assert.equal(elements.get("info").textContent,"逐字稿已複製。");
  assert.equal(elements.get("message").textContent,"");
});

test("background tabs skip the activity poll",async()=>{
  const {evaluate}=setup();
  await evaluate(`var polls=0;api=async()=>{polls++;return {active_id:null,items:[],total:0};};
    document.hidden=true;refreshActive();`);
  assert.equal(evaluate("polls"),0);
  await evaluate(`document.hidden=false;refreshActive();`);
  assert.equal(evaluate("polls"),1);
});

test("native field-sizing skips JS height writes while fallback sets scrollHeight",async()=>{
  const supported=setup({css:{supports:(p,v)=>p==="field-sizing"&&v==="content"}});
  await seedEditor(supported.evaluate);
  const sInput=supported.elements.get("transcript").children[0].children[1].children[0];
  sInput.style={};sInput.scrollHeight=88;sInput.value="abc";sInput.oninput();
  assert.equal(sInput.style.height,undefined);
  supported.evaluate("clearTimeout(editor.timer)");

  const fallback=setup({css:{supports:()=>false}});
  await seedEditor(fallback.evaluate);
  const fInput=fallback.elements.get("transcript").children[0].children[1].children[0];
  fInput.style={};fInput.scrollHeight=88;fInput.value="abc";fInput.oninput();
  assert.equal(fInput.style.height,"88px");
  fallback.evaluate("clearTimeout(editor.timer)");
});

test("scrollBehavior respects prefers-reduced-motion",()=>{
  const {evaluate,context}=setup();
  context.window=context;
  context.matchMedia=q=>({matches:q==="(prefers-reduced-motion: reduce)"});
  assert.equal(evaluate("scrollBehavior()"),"auto");
  context.matchMedia=()=>({matches:false});
  assert.equal(evaluate("scrollBehavior()"),"smooth");
});

test("confirmAction drives native dialog, reads returnValue and resets stale state",async()=>{
  const {evaluate,elements}=setup();
  const dialog=elements.get("confirmDialog");
  const handlers={};
  dialog.addEventListener=(name,fn)=>{handlers[name]=fn;};
  dialog.showModal=()=>{dialog.opened=true;dialog.returnValue="confirm";handlers.close();};
  const ok=await evaluate(`confirmAction({title:"刪除",body:"確定刪除？",confirmText:"刪除",danger:true})`);
  assert.equal(ok,true);
  assert.equal(dialog.opened,true);
  assert.equal(dialog.returnValue,"");
  assert.equal(elements.get("confirmTitle").textContent,"刪除");
  assert.equal(elements.get("confirmBody").textContent,"確定刪除？");
  assert.equal(elements.get("confirmOk").textContent,"刪除");
  assert.match(elements.get("confirmOk").className,/danger/);
  dialog.showModal=()=>{dialog.returnValue="";handlers.close();};
  const cancelled=await evaluate(`confirmAction({title:"其他",body:"確認？"})`);
  assert.equal(cancelled,false);
  assert.doesNotMatch(elements.get("confirmOk").className,/danger/);
});

test("empty history renders DOM placeholder and repeated controls carry context aria-labels",async()=>{
  const {evaluate,elements}=setup();
  await evaluate(`api=async()=>({items:[],total:0,active_id:null});history();`);
  const historyBox=elements.get("history");
  assert.equal(historyBox.children.length,1);
  assert.equal(historyBox.children[0].className,"history-empty");
  assert.match(historyBox.children[0].textContent,/紀錄會顯示在這裡/);

  const attrs=new Map();
  evaluate(`
    const origCreate=document.createElement;
    document.createElement=tag=>{
      const el=origCreate(tag);
      el.attrs={};
      el.setAttribute=(k,v)=>{el.attrs[k]=v;};
      return el;
    };
  `);
  await evaluate(`api=async()=>({items:[{job_id:"J1",status:"completed",created_at:0,last_position_sec:12,request:{title:"週會"}}],total:1,active_id:null});history();`);
  const delButton=historyBox.children[0].children[1];
  assert.equal(delButton.attrs["aria-label"],"刪除「週會」");

  await seedEditor(evaluate,"completed");
  const segBox=elements.get("transcript").children[0].children[1];
  const [textarea,tools]=segBox.children;
  assert.equal(textarea.attrs["aria-label"],"修訂 00:00:00 語句");
  assert.equal(tools.children[0].attrs["aria-label"],"刪除 00:00:00 語句");
  tools.children[0].onclick();
  assert.equal(tools.children[0].attrs["aria-label"],"復原刪除 00:00:00 語句");
  evaluate("clearTimeout(editor.timer)");
});

test("copyText restores focus after fallback and surfaces error when both paths fail",async()=>{
  const {evaluate,elements,context}=setup();seedCompleted(evaluate);
  let restored=false,removed=false;
  context.navigator={clipboard:{writeText:async()=>{throw new Error("http context");}}};
  evaluate(`
    document.activeElement={focus(opts){globalThis.focusOpts=opts;}};
    document.body={append(node){globalThis.tempField=node;node.remove=()=>{globalThis.fieldRemoved=true;};node.select=()=>{};}};
    document.execCommand=()=>false;
    document.createRange=()=>({selectNodeContents(){}});
    window={getSelection:()=>({removeAllRanges(){},addRange(){}})};
  `);
  await elements.get("copy").onclick();
  restored=!!evaluate("globalThis.focusOpts?.preventScroll");
  removed=!!evaluate("globalThis.fieldRemoved");
  assert.equal(restored,true);
  assert.equal(removed,true);
  assert.match(elements.get("message").textContent,/無法自動複製/);
  assert.equal(elements.get("info").textContent,"");
});

test("yieldToMain prefers scheduler.yield when available",async()=>{
  const {evaluate,context}=setup();
  let yielded=false;
  context.window={scheduler:{yield:async()=>{yielded=true;}}};
  await evaluate("yieldToMain()");
  assert.equal(yielded,true);
});

test("adoptCutCheck aborts if editor becomes busy while waiting for confirmation",async()=>{
  const {evaluate}=setup();await seedEditor(evaluate);
  await evaluate(`
    var posted=0;
    confirm=()=>true;
    api=async()=>{posted++;return {version:1,rows:[]};};
    const pending=adoptCutCheck({cut_sec:8,start_sec:0,end_sec:10,segment_ids:[1],agree:false,score:0.4,raw_text:"fixed",text:"fixed"});
    editor.inserting=true;
    pending;
  `);
  assert.equal(evaluate("posted"),0);
});

test("English UI switches dynamic labels, translates error codes and exports with lang=en",async()=>{
  const {evaluate,elements,exports,context}=setup({lang:"en"});
  await seedEditor(evaluate,"completed");
  assert.equal(elements.get("status").textContent,"Completed");
  assert.match(elements.get("saveStatus").textContent,/Edits saved locally/);

  const urls=[];
  context.fetch=async path=>{urls.push(path);return {ok:false,json:async()=>({code:"invalid_export",message:"中文錯誤"})};};
  await exports[0].onclick();
  assert.match(urls[0],/\/export\?format=md&variant=display&lang=en$/);
  assert.equal(elements.get("message").textContent,"Unsupported export format.");

  evaluate(`I18N.setLang("zh-Hant",{persist:false});`);
  assert.equal(elements.get("status").textContent,"已完成");
  assert.match(elements.get("saveStatus").textContent,/修訂已儲存於本機/);
});

test("selecting a non-Chinese language turns off traditional conversion and warns on breeze-asr-25",()=>{
  const {evaluate,elements}=setup();
  evaluate(`cpuSlowModels=new Set(["breeze-asr-25"]);$("traditional").checked=true;$("device").value="cuda";$("model").value="breeze-asr-25";`);
  evaluate(`$("language").value="ja";$("language").onchange();`);
  assert.equal(elements.get("traditional").checked,false);
  assert.match(elements.get("modelWarning").textContent,/breeze-asr-25/);
  evaluate(`$("language").value="zh";$("language").onchange();`);
  assert.equal(elements.get("traditional").checked,true);
  assert.equal(elements.get("modelWarning").textContent,"");
});

test("switching language while a job loads keeps the load alive and only retranslates the idle view",async()=>{
  const {evaluate,elements}=setup();
  assert.equal(elements.get("status").textContent,"選擇檔案，開始第一份會議逐字稿。");
  evaluate(`I18N.setLang("en",{persist:false});`);
  assert.equal(elements.get("status").textContent,evaluate(`tr("status.idle")`));
  assert.notEqual(elements.get("status").textContent,"選擇檔案，開始第一份會議逐字稿。");
  evaluate(`I18N.setLang("zh-Hant",{persist:false});`);
  await evaluate(`
    var release;
    EventSource=class{addEventListener(){}close(){}};
    api=async path=>{
      if(path==="/api/jobs/B")return new Promise(resolve=>{release=resolve;});
      if(path.endsWith("/revisions"))return {version:0,rows:[]};
      if(path.includes("/segments?"))return [];
      return {items:[],total:0,active_id:null};
    };
    var loading=selectJob("B");
  `);
  const before=evaluate("generation");
  evaluate(`I18N.setLang("en",{persist:false});`);
  assert.equal(evaluate("generation"),before,"切換語言不可讓載入中的任務失效");
  await evaluate(`release({job_id:"B",status:"completed",request:{title:"Loaded B"},duration_sec:1,last_position_sec:1,elapsed_sec:1,warnings:[]});loading`);
  assert.equal(evaluate("selected?.job_id"),"B");
  assert.equal(elements.get("jobTitle").textContent,"Loaded B");
  assert.equal(elements.get("status").textContent,"Completed");
});

test("English remaining-time text reads naturally for every estimate state",()=>{
  const {evaluate,elements}=setup({lang:"en"});
  const show=extra=>evaluate(`showMeta({job_id:"A",status:"transcribing",request:{title:"A"},duration_sec:8000,last_position_sec:2200,elapsed_sec:600,warnings:[],...${JSON.stringify(extra)}});`);
  show({execution_state:"running",active_elapsed_sec:600,continuations:[{from_sec:2000}]});
  assert.match(elements.get("timing").textContent,/ · ~04:50:00 left$/);
  show({execution_state:"paused",control_seq:1});
  assert.doesNotMatch(elements.get("timing").textContent,/(paused|estimating…) left/);
});

test("Cantonese is offered only with large-v3-turbo and falls back to Chinese with a notice",()=>{
  const {evaluate,elements}=setup();
  evaluate(`yueModels=new Set(["large-v3-turbo"]);$("model").value="small";updateModelWarning();`);
  assert.equal(elements.get("langYue").disabled,true);
  evaluate(`$("model").value="large-v3-turbo";$("model").onchange();`);
  assert.equal(elements.get("langYue").disabled,false);
  evaluate(`$("language").value="yue";$("language").onchange();$("model").value="small";$("model").onchange();`);
  assert.equal(elements.get("language").value,"zh");
  assert.equal(elements.get("traditional").checked,true);
  assert.match(elements.get("modelWarning").textContent,/粵語需使用 large-v3-turbo/);
  evaluate(`$("language").value="en";$("language").onchange();`);
  assert.equal(elements.get("modelWarning").textContent,"");
});

test("less common languages stay folded until expanded; folding back resets to Chinese",()=>{
  const {evaluate,elements}=setup();
  assert.equal(elements.get("moreLanguagesToggle").textContent,"顯示更多語言");
  elements.get("moreLanguagesToggle").onclick();
  assert.equal(elements.get("moreLanguages").hidden,false);
  assert.equal(elements.get("moreLanguages").disabled,false);
  assert.equal(elements.get("moreLanguagesToggle").textContent,"收合其他語言");
  evaluate(`$("language").value="fr";$("language").onchange();`);
  elements.get("moreLanguagesToggle").onclick();
  assert.equal(elements.get("moreLanguages").hidden,true);
  assert.equal(elements.get("language").value,"zh");
  evaluate(`I18N.setLang("en",{persist:false});`);
  assert.equal(elements.get("moreLanguagesToggle").textContent,"Show more languages");
});
