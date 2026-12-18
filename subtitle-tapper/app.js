/* code2video subtitle-tapper © 2026 4everzz — https://github.com/4everzz/code2video | PolyForm Noncommercial 1.0.0; noncommercial use only; see LICENSE and NOTICE.md.
   字幕打点台：零依赖本地前端。核心数据是“首次可见帧”；渲染器着纸帧 = frame + 1。 */
(() => {
'use strict';
const $ = s => document.querySelector(s);
const clone = o => JSON.parse(JSON.stringify(o));
const audio = new Audio('/audio');
audio.preload = 'auto';
// 仅浏览器试听增益：不进入手动时间表，不修改音频文件，也不参与渲染。
const volumeSlider = $('#volume'), volumeOutput = $('#volume-output');
function applyMonitorVolume(){
  const raw=Number(volumeSlider.value), v=Number.isFinite(raw)?Math.max(0,Math.min(1,raw/100)):0.35;
  audio.volume=v;volumeOutput.textContent=Math.round(v*100)+'%';
  try{localStorage.setItem('code2video.tapper.monitorVolume',String(Math.round(v*100)));}catch(_){}
}
try{const remembered=localStorage.getItem('code2video.tapper.monitorVolume');if(remembered!==null&&Number.isFinite(Number(remembered)))volumeSlider.value=String(Math.max(0,Math.min(100,Number(remembered))));}catch(_){}
applyMonitorVolume();
const ui = { lineList:$('#line-list'), paper:$('#paper'), preview:$('#preview-line'), empty:$('#stage-empty'), clock:$('#clock'), fclock:$('#frame-clock'), seek:$('#seek'), dur:$('#duration-label'), save:$('#save-state'), toast:$('#toast') };
let project, baselineLines, state = {lines:[], selectedLine:0, selection:new Set(), mode:'review', dirty:false, history:[], saved:null, gid:1, previewKey:'', previewPrev:new Set(), rev:0, preRoll:null};
let raf = 0;
const HOLD_AFTER = 1.35;
const DEFAULT_LEAD_IN = 0.0;
function leadPrefsKey(){return 'code2video.tapper.leadIn.'+project.id;}
function getLead(line=currentLine()){const v=Number(line?.leadIn);return Number.isFinite(v)?Math.max(0,Math.min(15,v)):DEFAULT_LEAD_IN;}
function saveLeadPrefs(){try{const m={};for(const l of state.lines)m[l.id]=getLead(l);localStorage.setItem(leadPrefsKey(),JSON.stringify(m));}catch(_){}}
function syncLeadInput(){const v=getLead();$('#lead-seconds').value=String(v);}

function toast(msg,error=false){ui.toast.textContent=msg;ui.toast.className='toast show'+(error?' error':'');clearTimeout(toast.t);toast.t=setTimeout(()=>ui.toast.className='toast',error?3600:2100);}
const fmt = t => {t=Math.max(0,t);let m=Math.floor(t/60),s=t-m*60;return String(m).padStart(2,'0')+':'+s.toFixed(3).padStart(6,'0');};
function rawBounds(raw,fps,dur){
  const fons=raw.map(x=>Math.min(...x.rows.flat().flatMap(p=>p.impact))-1);
  return raw.map((x,i)=>{const f_on=fons[i];const imp=x.rows.flat().flatMap(p=>p.impact);const hold=x.end_hold??(imp[imp.length-1]+Math.trunc(HOLD_AFTER*fps));const next=i+1<raw.length?fons[i+1]:1e9;return {f_on,f_off:Math.min(next,hold,Math.trunc((dur-1.2)*fps))};});
}
function normalizeFontScale(v){const n=Number(v);return Number.isFinite(n)&&n>=0.6&&n<=1.6?n:1;}
function defaultStyle(heavy){return {strength:heavy?3:2,bold:true,red:Boolean(heavy),fontScale:1};}
function normalize(raw, bounds, targets, fps){
  const lines=[];
  for(const ln of raw){
    const chars=[]; let ci=0;
    ln.rows.forEach((row,ri)=>row.forEach(p=>{
      for(let q=0;q<p.text.length;q++){chars.push({key:ln.i+':'+ci,index:ci,ch:p.text[q],row:ri,heavy:Boolean(p.kw),baseline:p.impact[q]-1});ci++;}
    }));
    const lineEditable=chars.some(c=>targets.has(c.key));
    const groups=chars.map(c=>({id:'b'+c.key,row:c.row,heavy:c.heavy,editable:lineEditable,frame:c.baseline,chars:[c],...defaultStyle(c.heavy)}));
    lines.push({id:ln.i,text:chars.map(c=>c.ch).join(''),raw:ln,groups,endHold:ln.end_hold??null,bounds:bounds[ln.i],editable:lineEditable,start:0,end:0});
  }
  return lines;
}
function setInitialBounds(lines){
  const duration=project.durationFrames/project.fps;
  for(let i=0;i<lines.length;i++){
    const ln=lines[i];
    const eg=ln.groups.filter(g=>g.editable), anchors=eg.map(g=>g.chars[0].baseline), anchor=anchors.length?Math.min(...anchors):ln.bounds.f_on;
    const lead=Math.round(1.5*project.fps);
    ln.start=Math.max(0,anchor-lead)/project.fps;
    // 打点允许范围只受下一句/全曲边界限制，不能沿用旧字幕消失帧把后唱的字挡掉。
    ln.hardMax=i+1<lines.length?(lines[i+1].bounds.f_on-1):(ln.endHold!==null?ln.endHold-1:project.durationFrames-1);
    // 试听区间与成片字幕消失帧分开：必须给尾音、延音和回声留足时间。
    // 非末句一直听到下一句真正开始后再留 200ms；末句一直听到全曲结束，绝不提前循环。
    if(i+1<lines.length){
      const nextLineBegins=lines[i+1].bounds.f_on/project.fps;
      ln.end=Math.min(duration,nextLineBegins+0.20);
    }else{
      ln.end=duration;
    }
    if(ln.end<=ln.start+0.10)ln.end=Math.min(duration,ln.start+1.0);
  }
}
function repairMergedGroupFrames(groups){
  for(let i=0;i<groups.length;i++){
    const g=groups[i];if(g.chars.length<2)continue;
    let prev=null,next=null;
    for(let j=i-1;j>=0;j--){if(groups[j].frame!==null){prev=groups[j];break;}}
    for(let j=i+1;j<groups.length;j++){if(groups[j].frame!==null){next=groups[j];break;}}
    const invalid=g.frame===null||(prev&&g.frame<=prev.frame)||(next&&g.frame>=next.frame);
    if(!invalid)continue;
    const min=prev?prev.frame+1:0,max=next?next.frame-1:project.durationFrames-1;
    let f=Number.isInteger(g.chars[0].baseline)?g.chars[0].baseline:null;
    if(f===null||f<min||f>max)f=Math.min(max,Math.max(min,prev?prev.frame+1:max));g.frame=f;
  }
  return groups;
}
function restoreSaved(saved, fresh){
  if(!saved || !Array.isArray(saved.lines)) return false;
  try{
    for(const line of state.lines){
      const s=saved.lines.find(l=>l.id===line.id); if(!s)return false;
      const byKey=new Map(); line.groups.forEach(g=>g.chars.forEach(c=>byKey.set(c.key,c)));
      const used=new Set(); const ng=[];
      for(const sg of s.groups||[]){
        const chars=[]; for(const ch of sg.chars||[]){const c=byKey.get(ch.key??ch);if(!c||used.has(c.key))throw Error('bad chars');chars.push(c);used.add(c.key);}
        if(!chars.length)throw Error('empty');
        if(sg.frame!==null&&(!Number.isInteger(sg.frame)||sg.frame<0||sg.frame>=project.durationFrames))throw Error('bad frame');
        ng.push({id:sg.id,row:chars[0].row,heavy:chars[0].heavy,editable:Boolean(sg.editable),frame:sg.frame,chars,strength:Number.isInteger(sg.strength)&&sg.strength>=1&&sg.strength<=4?sg.strength:(chars[0].heavy?3:2),bold:sg.bold===undefined?true:Boolean(sg.bold),red:sg.red===undefined?Boolean(chars[0].heavy):Boolean(sg.red),fontScale:normalizeFontScale(sg.fontScale)});
      }
      if(used.size!==byKey.size)throw Error('missing chars');
      const lineEditable=ng.some(g=>g.editable);ng.forEach(g=>g.editable=lineEditable);line.groups=repairMergedGroupFrames(ng);line.editable=lineEditable;
    }
    state.gid=Date.now(); return true;
  }catch(e){console.warn('saved state ignored',e);return false;}
}
function snapshot(){return JSON.stringify(state.lines.map(l=>l.groups));}
function pushUndo(){state.history.push(snapshot());if(state.history.length>80)state.history.shift();}
function undo(){if(!state.history.length){toast('没有可撤销的步骤');return;}if(state.preRoll)cancelPreRoll();let prev=state.history.pop();let data=JSON.parse(prev);state.lines.forEach((l,i)=>{l.groups=data[i];});state.selectedLine=Math.min(state.selectedLine,state.lines.length-1);state.mode='review';state.selection.clear();state.dirty=true;audio.pause();renderAll();toast('已撤销上一步');}
function currentLine(){return state.lines[state.selectedLine];}
function refreshLineMeta(line){const editable=line.groups.some(g=>g.editable);line.groups.forEach(g=>g.editable=editable);line.editable=editable;return editable;}
function editableGroups(line=currentLine()){return line.groups.filter(g=>g.editable);}
function pendingGroups(line=currentLine()){return editableGroups(line).filter(g=>g.frame===null);}
function lineText(g){return g.chars.map(c=>c.ch).join('');}
function manualObject(){
  return {schema:'code2video.manual-cues.v1',projectId:project.id,fps:project.fps,baselineId:project.baselineId,source:'manual-tapping',latencyMs:Number($('#latency').value)||0,lines:state.lines.map(l=>({id:l.id,text:l.text,editable:refreshLineMeta(l),endExclusiveFrame:l.bounds.f_off,groups:l.groups.map(g=>({id:g.id,text:lineText(g),row:g.row,heavy:g.heavy,editable:g.editable,frame:g.frame,strength:g.strength??(g.heavy?3:2),bold:g.bold!==false,red:Boolean(g.red),fontScale:normalizeFontScale(g.fontScale),chars:g.chars.map(c=>c.key)}))}))};
}

function renderLineList(){
  ui.lineList.innerHTML='';let unlockedChars=0;const capturing=state.mode==='mark'||state.mode==='coarse'||Boolean(state.preRoll);
  for(const l of state.lines){
    const editable=refreshLineMeta(l);if(editable)unlockedChars+=l.groups.reduce((n,g)=>n+g.chars.length,0);
    const row=document.createElement('div');row.className='line-row'+(l.id===state.selectedLine?' active':'');
    const b=document.createElement('button');b.type='button';b.className='line-item'+(l.id===state.selectedLine?' active':'')+(editable?' target':'')+(editable&&l.groups.every(g=>g.frame!==g.chars[0].baseline)?' edited':'');
    b.innerHTML=`<span class="num">${String(l.id+1).padStart(2,'0')}</span><span class="txt">${l.text}</span>`;
    b.addEventListener('click',()=>selectLine(l.id));
    const lock=document.createElement('button');lock.type='button';const lockBlocked=capturing||(editable&&l.groups.some(g=>g.frame===null));
    lock.className='line-lock-toggle '+(editable?'unlocked':'locked');lock.textContent=editable?'🔓':'🔒';lock.disabled=lockBlocked;
    lock.setAttribute('aria-pressed',String(!editable));lock.setAttribute('aria-label',lockBlocked?(capturing?'停止打点后再切换整句锁定':`「${l.text}」完成打点后再锁定`):(editable?`锁住整句「${l.text}」`:`解锁整句「${l.text}」`));
    lock.title=lockBlocked?(capturing?'正在打点；先停止后再切换整句锁定':'本句还有待打定格，先完成打点再锁定'):(editable?`点一下锁住整句「${l.text}」`:`点一下解锁整句「${l.text}」`);
    lock.addEventListener('click',()=>toggleLineLock(l.id));
    row.append(b,lock);ui.lineList.appendChild(row);
  }
  $('#edit-count').textContent='当前可调 '+unlockedChars+' 字';
  ui.lineList.querySelector('.active')?.scrollIntoView({block:'nearest'});
}
function savePill(){
  if(state.dirty){ui.save.textContent='● 有未保存修改（本机已备份）';ui.save.className='pill dirty';}
  else if(state.saved?.draft){ui.save.textContent='● 草稿已保存到项目';ui.save.className='pill saved';}
  else if(state.saved){ui.save.textContent='● 已保存到项目';ui.save.className='pill saved';}
  else {ui.save.textContent='V5 基线 · 未改';ui.save.className='pill muted';}
}
function renderPaper(){
  const line=currentLine();refreshLineMeta(line);ui.paper.innerHTML='';
  $('#line-heading').textContent=`${String(line.id+1).padStart(2,'0')} · ${line.text}`;
  $('#paper').setAttribute('data-line',line.id);
  for(const g of line.groups){
    const b=document.createElement('button');const isSel=state.selection.has(g.id);const isPending=g.frame===null;const isNext=state.mode==='mark'&&pendingGroups(line)[0]?.id===g.id;
    b.className='group'+(g.heavy?' heavy':'')+(g.red?' accent':'')+(g.editable?'':' locked')+(isSel?' selected':'')+(isPending?' pending':'')+(isNext?' next':'');b.dataset.group=g.id;b.style.setProperty('--group-scale',String(normalizeFontScale(g.fontScale)));b.setAttribute('aria-label',lineText(g)+(g.editable?'':' 已锁定'));
    b.innerHTML=`<span class="group-char">${g.chars.map(c=>`<span class="char-glyph" data-char-key="${c.key}">${c.ch}</span>`).join('')}</span><span class="group-time">${isPending?'待打点':`f${String(g.frame).padStart(4,'0')} · ${(g.frame/project.fps).toFixed(3)}s`}</span>`;
    b.title=g.editable?(isPending?'等待点击打点':'单击只选这一格；长按后拖到相邻格可合成一组；长按组内某字拖出去可拆成单字'):'整句已锁定；点左侧句目旁的锁可解锁';
    b.addEventListener('click',e=>onGroupClick(g.id,e));
    if(g.editable&&state.mode==='review')b.addEventListener('pointerdown',e=>beginLongPress(e,g));
    ui.paper.appendChild(b);
  }
  const eg=editBounds(line);
  const listen=`试听 ${fmt(line.start)}–${fmt(line.end)} · 开头留白 ${getLead(line).toFixed(1)}s`;
  $('#line-status').textContent=(line.editable?`整句可调 · f${eg.min}–f${eg.max}（首次可见帧）\n着纸落定 = 首次可见 + 1 帧`:'整句已锁定 · 点左侧锁可解锁')+'\n'+listen;
  const sel=line.groups.filter(g=>state.selection.has(g.id));
  const capturing=state.mode==='mark'||state.mode==='coarse';['#lead-seconds','#lead-minus','#lead-plus','#lead-zero'].forEach(id=>$(id).disabled=capturing);const sg=!capturing&&sel.length===1&&sel[0].editable?sel[0]:null;
  const curStrength=sg?(sg.strength??(sg.heavy?3:2)):null;
  document.querySelectorAll('.strength-btn').forEach(b=>{b.disabled=!sg;b.classList.toggle('active',sg&&Number(b.dataset.strength)===curStrength);});
  const boldBox=$('#style-bold'),redBox=$('#style-red');boldBox.disabled=!sg;redBox.disabled=!sg;boldBox.checked=sg?sg.bold!==false:false;redBox.checked=sg?Boolean(sg.red):false;boldBox.closest('label').classList.toggle('disabled',!sg);redBox.closest('label').classList.toggle('disabled',!sg);
  const sizeInput=$('#style-font-scale'),sizeOut=$('#style-font-scale-output'),sizeReset=$('#style-font-reset'),curScale=sg?normalizeFontScale(sg.fontScale):1;sizeInput.disabled=!sg;sizeReset.disabled=!sg||Math.abs(curScale-1)<1e-6;sizeInput.value=String(Math.round(curScale*100));sizeOut.textContent=Math.round(curScale*100)+'%';
  $('#style-hint').textContent=sg?`正在设置「${lineText(sg)}」：字体大小、出场力度、粗细、颜色可独立调整`:'未选格不会改样式 · 普通字默认：100%＋标准＋加粗＋不标红；原强调字默认：100%＋强＋加粗＋标红';
  $('#btn-merge').disabled=state.mode!=='review'||sel.length<2||sel.some(g=>!g.editable);
  $('#btn-split').disabled=state.mode!=='review'||!sel.length||sel.some(g=>!g.editable||g.chars.length<2);
  $('#btn-clear-sel').disabled=!sel.length;
  const canNudge=state.mode==='review'&&sel.length===1&&sel[0].editable&&sel[0].frame!==null;
  $('#btn-nudge-minus').disabled=!canNudge;$('#btn-nudge-plus').disabled=!canNudge;
  const pendingNow=pendingGroups(line).length;$('#btn-record').disabled=!line.editable||state.mode==='coarse';$('#btn-record').classList.toggle('recording',state.mode==='mark');$('#btn-record').textContent=state.mode==='mark'?'■ 停止打点':(pendingNow?`● 继续打点（${pendingNow}组待定）`:'● 重录本段');
  $('#btn-review').disabled=capturing;$('#btn-coarse').disabled=!line.editable||state.mode==='mark';$('#btn-coarse').classList.toggle('recording',state.mode==='coarse');$('#btn-coarse').textContent=state.mode==='coarse'?'■ 停止粗打':`● 粗打整句 · 一字一拍`;
  $('#btn-undo').disabled=!state.history.length;
  const coarsePanel=$('#coarse-panel');coarsePanel.hidden=state.mode!=='coarse';
  if(state.preRoll){
    $('#record-title').textContent='准备开始 · 空白时间不能打点';$('#record-help').textContent=`先留白 ${getLead(line).toFixed(1)} 秒做准备；倒计时结束才开始播放并接收第一拍。点暂停可取消。`;
  }else if(state.mode==='coarse'){
    const all=editableGroups(line),remain=pendingGroups(line),next=remain[0],done=all.length-remain.length;
    $('#record-title').textContent='正在粗打 · 一字一拍';$('#record-help').textContent='听到下一拍就点击“打拍”或按空格；系统按顺序拆给每个字。';
    $('#tap-progress').textContent=`第 ${Math.min(done+1,all.length)} / ${all.length} 拍`;
    $('#tap-next').textContent=next?`下一拍 → 「${lineText(next)}」`:'全部打完，即将自动回放';
  }else if(state.mode==='mark'){
    const next=pendingGroups(line)[0];$('#record-title').textContent='正在打点 · 等声音出现';$('#record-help').textContent=next?`下一格：「${lineText(next)}」　点击这个方格或按空格记录`:'打点完成';
  }else if(pendingGroups(line).length){const n=pendingGroups(line).length;$('#record-title').textContent=`有 ${n} 组字尚未定时`;$('#record-help').textContent='点“继续打点”只补这些待定格，已标好的格会保留；正在播放时也可直接点红色虚线格记录当前时刻。';}
  else{$('#record-title').textContent='对不准时用打点台';$('#record-help').textContent='先点“粗打整句”按空格逐拍，再合并字组并用 ←/→ 逐帧推早推后；局部补打才用“重录本段”。记录的是首次明显出现帧。';}
}
function editBounds(line){
  let min=0,max=line.hardMax??(project.durationFrames-1);
  const eg=editableGroups(line); if(!eg.length)return{min,max};
  const firstIndex=line.groups.findIndex(g=>g.editable);const lastIndex=line.groups.findLastIndex(g=>g.editable);
  if(firstIndex>0 && line.groups[firstIndex-1].frame!==null)min=line.groups[firstIndex-1].frame+1;
  // Editable override suffix must also stay before the next (possibly locked) group.
  if(lastIndex+1<line.groups.length && line.groups[lastIndex+1].frame!==null)max=Math.min(max,line.groups[lastIndex+1].frame-1);
  return{min,max};
}
function workingKey(){return 'code2video.tapper.working.'+project.id;}
let saveInFlight=null,switchingLine=false;
async function saveToProject(reason='manual'){
  if(!project)return false;
  if(saveInFlight){await saveInFlight;if(state.dirty)return saveToProject(reason);return true;}
  if(!state.dirty){if(reason==='manual')toast(state.saved?.draft?'当前草稿已保存到项目':'当前内容已保存到项目');return true;}
  const payload=manualObject(),rev=state.rev;if(reason==='manual'){ui.save.textContent='保存中…';ui.save.className='pill dirty';}
  const job=(async()=>{try{const r=await fetch('/api/autosave',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const d=await r.json();if(!r.ok)throw Error(d.error||'保存失败');if(state.rev===rev){state.saved={...payload,savedAt:d.savedAt,draft:Boolean(d.draft)};state.dirty=false;persistWorking();savePill();}if(reason==='manual')toast(d.draft?'已保存草稿到项目；还有待定格，补齐后自动生成渲染表':`已保存到项目并生成渲染器时间表`);else if(reason==='switch')toast(d.draft?'切换前已自动保存草稿（还有待定格）':'切换前已自动保存当前句');return true;}catch(e){savePill();if(reason!=='manual')toast('保存失败：'+e.message,true);else toast(e.message,true);return false;}})();
  saveInFlight=job;try{return await job;}finally{if(saveInFlight===job)saveInFlight=null;}
}
function persistWorking(){
  if(!project)return;state.rev++;
  try{if(state.dirty)localStorage.setItem(workingKey(),JSON.stringify({baselineId:project.baselineId,manual:manualObject()}));else localStorage.removeItem(workingKey());}catch(_){}
}
function renderAll(){renderLineList();renderPaper();savePill();updatePreview(true);persistWorking();}
function fmtShortTime(t){t=Math.max(0,t);const m=Math.floor(t/60),s=Math.floor(t%60);return `${m}:${String(s).padStart(2,'0')}`;}
function lineOverviewInfo(line,index){
  const first=line.groups.find(g=>Number.isInteger(g.frame));
  const last=[...line.groups].reverse().find(g=>Number.isInteger(g.frame));
  const next=state.lines[index+1],nextFirst=next?.groups.find(g=>Number.isInteger(g.frame));
  const on=first?first.frame:line.bounds.f_on;
  const lastFrame=last?last.frame:Math.max(on,line.bounds.f_off-1);
  const nextOn=next?(nextFirst?nextFirst.frame:next.bounds.f_on):1e9;
  const hold=line.endHold??(lastFrame+Math.trunc(HOLD_AFTER*project.fps));
  const hardEnd=Math.trunc((project.durationFrames/project.fps-1.2)*project.fps);
  const off=Math.max(on+1,Math.min(nextOn,hold,hardEnd));
  return {line,index,on,off,pendingCount:line.groups.filter(g=>g.editable&&g.frame===null).length,groups:line.groups.length,chars:line.groups.reduce((n,g)=>n+g.chars.length,0)};
}
function renderOverview(){
  if(!project)return;
  const duration=project.durationFrames/project.fps;
  const infos=state.lines.map((line,index)=>lineOverviewInfo(line,index));
  const locked=infos.filter(x=>!x.line.editable).length,unlocked=infos.length-locked,pending=infos.reduce((n,x)=>n+x.pendingCount,0);
  const totalChars=infos.reduce((n,x)=>n+x.chars,0),totalGroups=infos.reduce((n,x)=>n+x.groups,0);
  $('#overview-subtitle').textContent=`${project.title||project.id} · 总时长 ${fmt(duration)} · ${project.fps} fps · ${project.durationFrames} 帧`;
  const stats=$('#overview-stats');stats.innerHTML='';
  const addStat=(label,value,sub)=>{const d=document.createElement('div');d.className='overview-stat';const a=document.createElement('span'),b=document.createElement('strong'),c=document.createElement('small');a.textContent=label;b.textContent=value;c.textContent=sub;d.append(a,b,c);stats.appendChild(d);};
  addStat('总时长',fmt(duration),`${project.fps} fps · ${project.durationFrames} 帧`);
  addStat('歌词句目',`${infos.length} 句`,`已锁定 ${locked} · 可调 ${unlocked}`);
  addStat('字幕统计',`${totalChars} 字 / ${totalGroups} 格`,pending?`有 ${pending} 格待打点`:'时间已完整');
  addStat('当前句目',`第 ${state.selectedLine+1} 句`,'点时间线或明细行可跳转');

  const timeline=$('#overview-timeline');timeline.innerHTML='';timeline.style.minWidth=Math.max(980,Math.ceil(duration*12))+'px';
  const base=document.createElement('div');base.className='overview-track-base';timeline.appendChild(base);
  const step=duration<=100?5:(duration<=200?10:20);
  for(let t=0;t<=duration+1e-6;t+=step){const tick=document.createElement('div');tick.className='overview-tick';const pct=Math.min(100,Math.max(0,t/duration*100));tick.style.left=pct+'%';const label=document.createElement('label');label.textContent=fmtShortTime(t);if(pct>97){label.style.left='auto';label.style.right='4px';}tick.appendChild(label);timeline.appendChild(tick);}
  for(const info of infos){
    const {line,index,on,off,pendingCount}=info,lockedLine=!line.editable;
    const left=Math.max(0,Math.min(100,on/project.durationFrames*100)),width=Math.max(.35,Math.min(100-left,(off-on)/project.durationFrames*100));
    const block=document.createElement('button');block.type='button';block.className='overview-block '+(lockedLine?'locked':'unlocked')+(pendingCount?' pending':'')+(index===state.selectedLine?' active':'');block.style.left=left+'%';block.style.width=width+'%';
    block.title=`第 ${index+1} 句：${line.text}\n显示 ${fmt(on/project.fps)}–${fmt(off/project.fps)} · ${((off-on)/project.fps).toFixed(2)}s\n${lockedLine?'🔒 已锁定':`🔓 可调${pendingCount?' · '+pendingCount+' 格待打点':''}`}\n点击跳转`;
    const num=document.createElement('b');num.textContent=String(index+1).padStart(2,'0');block.appendChild(num);
    if(width>=1.1){const txt=document.createElement('span');txt.textContent=line.text;block.appendChild(txt);}
    block.addEventListener('click',()=>goToOverviewLine(line.id));timeline.appendChild(block);
  }
  const playhead=document.createElement('div');playhead.id='overview-playhead';playhead.className='overview-playhead';timeline.appendChild(playhead);
  const nowLabel=document.createElement('div');nowLabel.id='overview-now';nowLabel.className='overview-now';timeline.appendChild(nowLabel);

  const tbody=$('#overview-table-body');tbody.innerHTML='';
  for(const info of infos){
    const {line,index,on,off,pendingCount}=info,lockedLine=!line.editable;
    const tr=document.createElement('tr');tr.tabIndex=0;tr.setAttribute('role','button');tr.className=(index===state.selectedLine?'selected ':'');tr.setAttribute('aria-label',`第 ${index+1} 句 ${line.text}，跳转编辑`);
    const addCell=(text,cls='')=>{const td=document.createElement('td');if(cls)td.className=cls;if(text instanceof Node)td.appendChild(text);else td.textContent=text;tr.appendChild(td);return td;};
    addCell(String(index+1).padStart(2,'0'),'overview-num');
    const chip=document.createElement('span');chip.className='overview-chip '+(pendingCount?'pending':(lockedLine?'locked':'unlocked'));chip.textContent=pendingCount?`待打点 ${pendingCount}`:(lockedLine?'🔒 已锁定':'🔓 可调');addCell(chip);
    addCell(line.text,'overview-line-text');
    addCell(`${fmt(on/project.fps)} – ${fmt(off/project.fps)}`,'overview-mono');
    addCell(`${((off-on)/project.fps).toFixed(2)} s`,'overview-mono');
    addCell(`${info.chars} 字 / ${info.groups} 格`,'overview-mono');
    tr.addEventListener('click',()=>goToOverviewLine(line.id));tr.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();goToOverviewLine(line.id);}});tbody.appendChild(tr);
  }
  updateOverviewPlayhead();
}
function updateOverviewPlayhead(){
  const modal=$('#overview-modal');if(!modal||modal.hidden||!project)return;
  const duration=project.durationFrames/project.fps,t=Math.max(0,Math.min(duration,audio.currentTime)),pct=duration?t/duration*100:0;
  const ph=$('#overview-playhead'),now=$('#overview-now');if(!ph||!now)return;ph.style.left=pct+'%';now.style.left=pct+'%';now.style.transform=pct<4?'translateX(0)':(pct>96?'translateX(-100%)':'translateX(-50%)');now.textContent=fmt(t);
}
function openOverview(){
  if(state.mode==='mark'||state.mode==='coarse'||state.preRoll){toast('先停止打点或取消准备，再打开全曲总览',true);return;}
  renderOverview();const modal=$('#overview-modal');modal.hidden=false;document.body.classList.add('overview-open');updateOverviewPlayhead();$('#overview-close').focus();
}
function closeOverview(){const modal=$('#overview-modal');if(!modal||modal.hidden)return;modal.hidden=true;document.body.classList.remove('overview-open');$('#btn-overview').focus();}
async function goToOverviewLine(id){closeOverview();if(id===state.selectedLine)seekLineStart();else await selectLine(id);}
function openResetConfirm(){if(state.mode==='mark'||state.mode==='coarse'||state.preRoll){toast('先停止打点或取消准备，再重置基线',true);return;}$('#reset-scope').textContent=`这不是只重置当前句，而是整首曲子的全部 ${state.lines.length} 句歌词。`;const modal=$('#reset-modal');modal.hidden=false;document.body.classList.add('overview-open');$('#reset-cancel').focus();}
function closeResetConfirm(){const modal=$('#reset-modal');if(!modal||modal.hidden)return;modal.hidden=true;document.body.classList.remove('overview-open');$('#btn-reset').focus();}
function resetToBaseline(){if(state.mode==='mark'||state.mode==='coarse')return;if(state.preRoll)cancelPreRoll();pushUndo();const fresh=clone(baselineLines);fresh.forEach((l,i)=>l.leadIn=getLead(state.lines[i]));setInitialBounds(fresh);state.lines=fresh;state.gid=Date.now();state.saved=null;state.dirty=true;state.selection.clear();state.mode='review';state.previewKey='__force__';audio.pause();renderAll();seekLineStart();toast('已恢复整首曲子的基线，可撤销一步');}
async function selectLine(id){if(state.mode==='mark'||state.mode==='coarse'){toast('正在录制，请先完成或按 Esc／暂停停止');return;}if(state.preRoll){cancelPreRoll();audio.pause();}if(id===state.selectedLine)return;if(switchingLine)return;switchingLine=true;try{if(state.dirty){const ok=await saveToProject('switch');if(!ok)return;}state.selectedLine=id;state.mode='review';state.selection.clear();state.previewKey='__force__';audio.pause();renderAll();seekLineStart();}finally{switchingLine=false;}}
let pressState=null,suppressClickUntil=0,ghostEl=null;
function clearDropHints(){document.querySelectorAll('.drop-target,.dragging-source').forEach(x=>x.classList.remove('drop-target','dragging-source'));document.body.classList.remove('extract-ready');}
function cancelLongPress(){if(pressState){clearTimeout(pressState.timer);try{if(pressState.tile?.hasPointerCapture?.(pressState.pointerId))pressState.tile.releasePointerCapture(pressState.pointerId);}catch(_){}pressState=null;}if(ghostEl){ghostEl.remove();ghostEl=null;}clearDropHints();}
function toggleLineLock(id){
  if(state.mode==='mark'||state.mode==='coarse'||state.preRoll){toast('先停止打点或取消准备，再切换整句锁定',true);return;}
  const line=state.lines.find(l=>l.id===id);if(!line)return;refreshLineMeta(line);
  if(line.editable&&pendingGroups(line).length){toast(`第 ${line.id+1} 句还有待打定格，先完成打点再锁定整句`,true);return;}
  const next=!line.editable;pushUndo();line.groups.forEach(g=>g.editable=next);line.editable=next;
  if(state.selectedLine===line.id)state.selection.clear();state.dirty=true;state.previewKey='__force__';renderAll();
  toast(next?`已解锁整句「${line.text}」：整句都可修改`:`已锁住整句「${line.text}」：后续不会改动它`);
}
function onGroupClick(id,e){
  if(performance.now()<suppressClickUntil)return;const line=currentLine(),g=line.groups.find(x=>x.id===id);if(!g)return;
  if(state.mode==='coarse'){toast('粗打中：请点击“打拍”按钮或按空格');return;}
  if(state.mode==='mark'){if(!g.editable){toast('整句已锁定；点左侧句目旁的锁可先解锁');return;}stampGroup(id);return;}
  if(!g.editable){toast('整句已锁定；点左侧句目旁的锁可解锁，再修改');return;}
  if(g.frame===null){stampGroup(id);return;}
  const additive=Boolean(e&&(e.shiftKey||e.ctrlKey||e.metaKey));if(additive){if(state.selection.has(id))state.selection.delete(id);else state.selection.add(id);}else state.selection=new Set([id]);renderPaper();
}
function beginLongPress(e,g){
  if(e.button!==0||state.mode!=='review'||!g.editable)return;
  const charEl=e.target.closest('.char-glyph'),multi=g.chars.length>1,startX=e.clientX,startY=e.clientY,pointerId=e.pointerId;
  const charKey=multi&&charEl?charEl.dataset.charKey:null;
  cancelLongPress();const tile=e.currentTarget;
  pressState={gid:g.id,charKey,pointerId,startX,startY,active:false,tile};
  try{tile.setPointerCapture?.(pointerId);}catch(_){}
  pressState.timer=setTimeout(()=>activateLongPress(tile,startX,startY),300);
}
function activateLongPress(tile,x,y){
  if(!pressState)return;pressState.active=true;tile.classList.add('dragging-source');
  const g=currentLine().groups.find(q=>q.id===pressState.gid);if(!g)return cancelLongPress();
  const cs=g.chars.find(c=>c.key===pressState.charKey);ghostEl=document.createElement('div');ghostEl.className='drag-ghost';ghostEl.textContent=cs?cs.ch:lineText(g);document.body.appendChild(ghostEl);moveGhost(x,y);
}
function moveGhost(x,y){if(ghostEl){ghostEl.style.left=x+'px';ghostEl.style.top=y+'px';}}
function canMergeWhole(a,b){if(!a||!b||!a.editable||!b.editable)return false;const line=currentLine();return Math.abs(line.groups.indexOf(a)-line.groups.indexOf(b))===1&&a.row===b.row&&a.heavy===b.heavy&&normalizeFontScale(a.fontScale)===normalizeFontScale(b.fontScale);}
function dropTargetAt(x,y){
  if(!pressState)return{target:null,outside:false};const el=document.elementFromPoint(x,y),tile=el?.closest('.group'),line=currentLine(),src=line.groups.find(g=>g.id===pressState.gid);if(!src)return{target:null,outside:true};
  if(pressState.charKey){
    const ci=src.chars.findIndex(c=>c.key===pressState.charKey),c=src.chars[ci],si=line.groups.indexOf(src);if(!tile)return{target:null,outside:true};
    const tid=tile.dataset.group;if(tid===src.id)return{target:null,outside:false};const tg=line.groups.find(g=>g.id===tid),ti=line.groups.indexOf(tg);
    const ok=tg&&tg.editable&&tg.row===c.row&&tg.heavy===c.heavy&&normalizeFontScale(tg.fontScale)===normalizeFontScale(src.fontScale)&&((ci===src.chars.length-1&&ti===si+1)||(ci===0&&ti===si-1));return{target:ok?tid:null,outside:false};
  }
  if(!tile||tile.dataset.group===src.id)return{target:null,outside:false};const tg=line.groups.find(g=>g.id===tile.dataset.group);return{target:tg&&canMergeWhole(src,tg)?tg.id:null,outside:false};
}
function onLongPressMove(e){
  if(!pressState||e.pointerId!==pressState.pointerId)return;if(!pressState.active){if(Math.hypot(e.clientX-pressState.startX,e.clientY-pressState.startY)>14)cancelLongPress();return;}
  e.preventDefault();moveGhost(e.clientX,e.clientY);document.querySelectorAll('.drop-target').forEach(x=>x.classList.remove('drop-target'));const info=dropTargetAt(e.clientX,e.clientY);if(info.target){const tile=document.querySelector(`.group[data-group="${info.target}"]`);tile?.classList.add('drop-target');}document.body.classList.toggle('extract-ready',Boolean(info.outside&&pressState.charKey));
}
function onLongPressEnd(e){
  if(!pressState||e.pointerId!==pressState.pointerId)return;if(!pressState.active){cancelLongPress();return;}
  e.preventDefault();const {gid,charKey}=pressState,info=dropTargetAt(e.clientX,e.clientY);suppressClickUntil=performance.now()+100;cancelLongPress();finishDrop(gid,charKey,info.target,info.outside);
}
function cloneStyle(g){return{strength:g.strength??(g.heavy?3:2),bold:g.bold!==false,red:Boolean(g.red),fontScale:normalizeFontScale(g.fontScale)};}
function extractedGroup(g,chars){return{id:'u'+(state.gid++),row:g.row,heavy:g.heavy,editable:true,frame:g.frame,chars,...cloneStyle(g)};}
function finishDrop(gid,charKey,targetId,outside){
  const line=currentLine(),src=line.groups.find(g=>g.id===gid);if(!src)return;
  if(charKey){
    const ci=src.chars.findIndex(c=>c.key===charKey),si=line.groups.indexOf(src),c=src.chars[ci];
    if(targetId){
      const tg=line.groups.find(g=>g.id===targetId),ti=line.groups.indexOf(tg);let ng;
      if(ci===src.chars.length-1&&ti===si+1){pushUndo();const prefix=src.chars.slice(0,ci),frame=src.frame;ng={id:'u'+(state.gid++),row:src.row,heavy:src.heavy,editable:true,frame,chars:[c,...tg.chars],...cloneStyle(src)};line.groups.splice(si,2,...(prefix.length?[extractedGroup(src,prefix)]:[]),ng);}
      else if(ci===0&&ti===si-1){pushUndo();const suffix=src.chars.slice(1),frame=tg.frame;ng={id:'u'+(state.gid++),row:src.row,heavy:src.heavy,editable:true,frame,chars:[...tg.chars,c],...cloneStyle(tg)};line.groups.splice(ti,2,ng,...(suffix.length?[extractedGroup(src,suffix)]:[]));}
      else{toast('这个字只能拖到组外拆出，或与紧邻的同字号组合并',true);return;}
      state.selection=new Set([ng.id]);state.dirty=true;state.previewKey='__force__';renderAll();toast(`已把「${c.ch}」拖入相邻组，沿用最左字原始节拍 f${ng.frame}`);return;
    }
    if(!outside||src.chars.length<2){toast('把组内某个字拖到格子外面，就能单独拆出来',true);return;}
    pushUndo();const prefix=src.chars.slice(0,ci),suffix=src.chars.slice(ci+1),parts=[];if(prefix.length)parts.push(extractedGroup(src,prefix));const alone=extractedGroup(src,[c]);parts.push(alone);if(suffix.length)parts.push(extractedGroup(src,suffix));line.groups.splice(si,1,...parts);state.selection=new Set([alone.id]);state.dirty=true;state.previewKey='__force__';renderAll();toast(`已把「${c.ch}」拖出来成为独立的字，时间暂时保留`);return;
  }
  if(!targetId)return;const tg=line.groups.find(g=>g.id===targetId);if(!canMergeWhole(src,tg)){toast('只能拖到紧邻、同类且字体大小相同的可调格',true);return;}
  const si=line.groups.indexOf(src),ti=line.groups.indexOf(tg),left=Math.min(si,ti),ordered=si<ti?[src,tg]:[tg,src];pushUndo();const ng={id:'u'+(state.gid++),row:ordered[0].row,heavy:ordered[0].heavy,editable:true,frame:null,chars:ordered.flatMap(g=>g.chars),...cloneStyle(ordered[0])};ng.frame=ordered[0].frame;line.groups.splice(left,2,ng);state.selection=new Set([ng.id]);state.dirty=true;state.previewKey='__force__';renderAll();toast(`已把相邻字拖成一组「${lineText(ng)}」，沿用最左字原始节拍 f${ng.frame}`);
}
function mergeSelection(){
  const line=currentLine();let sel=line.groups.filter(g=>state.selection.has(g.id));
  if(sel.length<2){toast('先点选两个或更多相邻格子',true);return;}
  const idx=sel.map(g=>line.groups.indexOf(g)).sort((a,b)=>a-b);
  if(idx.some((x,i)=>i>0&&x!==idx[i-1]+1)){toast('只能合并相邻的格子，顺序中间不能隔着别的格',true);return;}
  if(sel.some(g=>!g.editable)){toast('锁定的格子不能参与合并',true);return;}
  if(new Set(sel.map(g=>g.row)).size>1){toast('不要跨换行合并；它们不在正文纸的同一行',true);return;}
  if(new Set(sel.map(g=>g.heavy)).size>1){toast('强调字和普通字字号不同，不能合在同一格',true);return;}
  if(new Set(sel.map(g=>normalizeFontScale(g.fontScale))).size>1){toast('字体大小不同的格不能合并；先调成相同大小',true);return;}
  pushUndo();const ordered=idx.map(i=>line.groups[i]);const ng={id:'u'+(state.gid++),row:ordered[0].row,heavy:ordered[0].heavy,editable:true,frame:ordered[0].frame,chars:ordered.flatMap(g=>g.chars),strength:ordered[0].strength??(ordered[0].heavy?3:2),bold:ordered[0].bold!==false,red:Boolean(ordered[0].red),fontScale:normalizeFontScale(ordered[0].fontScale)};line.groups.splice(idx[0],idx.length,ng);state.selection.clear();state.mode='review';state.dirty=true;state.previewKey='__force__';renderAll();toast(`已合并为「${lineText(ng)}」，沿用最左字原始节拍 f${ng.frame}`);
}
function splitSelection(){
  const line=currentLine();const sel=line.groups.filter(g=>state.selection.has(g.id));
  if(!sel.length||sel.some(g=>!g.editable||g.chars.length<2)){toast('请选择要拆开的、已合并的格子',true);return;}
  pushUndo();const newSel=new Set();
  for(const g of sel){const i=line.groups.indexOf(g);const singles=g.chars.map(c=>{const ng={id:'u'+(state.gid++),row:c.row,heavy:c.heavy,editable:true,frame:g.frame,chars:[c],strength:g.strength??(g.heavy?3:2),bold:g.bold!==false,red:Boolean(g.red),fontScale:normalizeFontScale(g.fontScale)};newSel.add(ng.id);return ng;});line.groups.splice(i,1,...singles);}
  state.selection.clear();state.mode='review';state.dirty=true;state.previewKey='__force__';renderAll();toast('已拆成单字格；各自的时间暂时保留，重录可分别打点');
}
function nudge(delta){
  const line=currentLine();const sel=line.groups.filter(g=>state.selection.has(g.id));if(sel.length!==1)return;const g=sel[0];if(!g.editable||g.frame===null)return;
  const i=line.groups.indexOf(g),prev=line.groups[i-1],next=line.groups[i+1],f=g.frame+delta;
  if(f<0||(prev&&f<=prev.frame)||(next&&f>=next.frame)||f>(line.hardMax??project.durationFrames-1)){toast('已到相邻格或下一句的边界，不能再移动',true);return;}
  pushUndo();g.frame=f;state.dirty=true;renderAll();toast(`「${lineText(g)}」${delta<0?'提前':'推后'} 1 帧 → f${f}（${(f/project.fps).toFixed(3)}s）`);
}
function setLeadIn(value){
  const line=currentLine();if(state.mode==='mark'||state.mode==='coarse'){toast('录制中不能修改留白，先按暂停停止',true);syncLeadInput();return;}
  const raw=Number(value),n=Number.isFinite(raw)?Math.round(Math.max(0,Math.min(15,raw))*2)/2:getLead(line);
  if(state.preRoll)cancelPreRoll();audio.pause();line.leadIn=n;saveLeadPrefs();syncLeadInput();audio.currentTime=line.start;state.mode='review';state.previewKey='__force__';renderAll();syncPlayButton();toast(n===0?'本句已设为不留白：开始播放就进入歌词':`本句开头留白已设为 ${n.toFixed(1)} 秒（仅试听准备，不改成片）`);
}
function setGroupStyle(patch,label){
  const line=currentLine(),sel=line.groups.filter(g=>state.selection.has(g.id));if(sel.length!==1||!sel[0].editable){toast('先点选一个已经定时的可调格',true);return;}const g=sel[0];pushUndo();Object.assign(g,patch);state.dirty=true;state.previewKey='__force__';renderAll();toast(`「${lineText(g)}」${label}`);
}
let playIntent='review';
function seekLineStart(){const l=currentLine();audio.currentTime=l.start;updatePreview(true);}
function cancelPreRoll(){if(!state.preRoll)return false;state.preRoll=null;audio.pause();state.mode='review';state.previewKey='__force__';return true;}
function beginTimedPlayback(mode,intent){
  state.mode=mode;playIntent=intent;audio.pause();const line=currentLine();audio.currentTime=line.start;audio.playbackRate=Number($('#speed').value);
  const ms=Math.round(getLead(line)*1000);state.preRoll=ms>0?{remainingMs:ms,last:performance.now(),mode,intent}:null;
  state.previewKey=state.preRoll?'__preroll__':'__force__';renderAll();syncPlayButton();
  if(!state.preRoll)audio.play().catch(e=>toast('浏览器未能播放音频：'+e.message,true));
}
function playReview(loopRequested){
  const line=currentLine();if(!editableGroups(line).length){toast('这一句已锁定；只可试听，不会修改');}
  state.mode='review';playIntent='review';state.selection.clear();const loopOn=$('#loop').checked;
  if(loopOn){beginTimedPlayback('review','review');return;}
  // 关闭循环＝全曲自由试听：从当前进度继续，不添加句首留白也不拉回句首。
  if(audio.currentTime>=project.durationFrames/project.fps-.05)audio.currentTime=0;audio.playbackRate=Number($('#speed').value);state.preRoll=null;renderPaper();audio.play().catch(e=>toast('浏览器未能播放音频：'+e.message,true));
}
function startRecording(){
  const line=currentLine();if(!refreshLineMeta(line))return;
  if(state.mode==='mark'){stopRecording();return;}
  const pending=pendingGroups(line);
  if(!pending.length){
    // 没有待定格时才表示整句重录；有撤销可恢复。
    pushUndo();for(const g of editableGroups(line))g.frame=null;state.dirty=true;
  }
  // 有待定格：只继续补这些格，绝对不清掉图中已经标好的时间。
  state.mode='mark';state.selection.clear();state.previewKey='__force__';playIntent='mark';beginTimedPlayback('mark','mark');
}
function startCoarse(){
  const line=currentLine();if(!refreshLineMeta(line))return;
  if(state.mode==='coarse'){stopRecording();return;}
  if(state.mode==='mark')return;
  // 粗打永远是“一字一拍”：只展开已解锁的整句，不碰锁定句。原分组/时间可撤销恢复。
  pushUndo();const rebuilt=[];
  for(const g of line.groups){
    if(!g.editable){rebuilt.push(g);continue;}
    for(const c of g.chars)rebuilt.push({id:'u'+(state.gid++),row:c.row,heavy:c.heavy,editable:true,frame:null,chars:[c],strength:g.strength??(g.heavy?3:2),bold:g.bold!==false,red:Boolean(g.red),fontScale:normalizeFontScale(g.fontScale)});
  }
  line.groups=rebuilt;state.mode='coarse';state.selection.clear();state.dirty=true;state.previewKey='__force__';playIntent='coarse';beginTimedPlayback('coarse','coarse');
}
function coarseTap(){
  if(state.mode!=='coarse')return;const next=pendingGroups()[0];if(!next)return;stampGroup(next.id);
}
function stopRecording(){const wasPre=Boolean(state.preRoll);state.preRoll=null;state.mode='review';state.dirty=true;audio.pause();state.previewKey='__force__';renderAll();syncPlayButton();toast(wasPre?'已取消准备并停止打点，进度保留':'已停止打点，进度保留');}
function stampGroup(id){
  if(state.preRoll){toast('开头空白时间不能打点，等倒计时结束再打第一拍',true);return;}
  const line=currentLine();const next=pendingGroups(line)[0];if(!next)return;
  if(id!==next.id){toast(`按歌曲顺序，下一格应是「${lineText(next)}」`,true);return;}
  const latency=Number($('#latency').value)||0;let f=Math.round((audio.currentTime-latency/1000)*project.fps);
  const eg=editableGroups(line),k=eg.indexOf(next);const prev=eg[k-1],bounds=editBounds(line);let min=bounds.min,max=bounds.max;
  if(prev&&prev.frame!==null)min=Math.max(min,prev.frame+1);
  if(f<min||f>max){toast(`这一下落在允许范围外；应在 f${min}–f${max}（${(min/project.fps).toFixed(3)}–${(max/project.fps).toFixed(3)}s）`,true);return;}
  pushUndo();next.frame=f;state.dirty=true;state.previewKey='__force__';
  const remain=pendingGroups(line);
  if(!remain.length){state.mode='review';playIntent='review';state.selection.clear();renderAll();toast(`「${lineText(next)}」已记在 f${f}。留白后自动回放本段检查`);beginTimedPlayback('review','review');}
  else {renderAll();toast(`「${lineText(next)}」→ f${f} · ${(f/project.fps).toFixed(3)}s`);}
}
function togglePlay(){
  // 准备倒计时中按暂停：立即取消并停止录制；打点中按暂停同样退出录制并保留已标点。
  if(state.preRoll){const wasCapture=state.mode==='mark'||state.mode==='coarse';if(wasCapture)stopRecording();else{state.preRoll=null;audio.pause();state.previewKey='__force__';renderAll();syncPlayButton();toast('已取消播放准备');}return;}
  if(state.mode==='mark'||state.mode==='coarse'){stopRecording();return;}
  if(!audio.paused){audio.pause();playIntent='review';return;}playReview($('#loop').checked);
}
function syncPlayButton(){
  const playing=Boolean(state.preRoll)||(!audio.paused&&!audio.ended);
  const b=$('#btn-play');b.textContent=playing?'❚❚':'▶';
  b.setAttribute('aria-label',playing?'暂停':'播放');b.title=playing?'暂停 (P)':'播放 (P)';
}
audio.addEventListener('play',syncPlayButton);
audio.addEventListener('playing',syncPlayButton);
audio.addEventListener('pause',syncPlayButton);
function tick(ts){
  const now=typeof ts==='number'?ts:performance.now();
  if(state.preRoll){
    const pr=state.preRoll;pr.remainingMs-=Math.max(0,now-pr.last);pr.last=now;
    ui.clock.textContent='准备 '+(Math.max(0,pr.remainingMs)/1000).toFixed(1)+'s';ui.fclock.textContent='空白';ui.empty.style.display='block';updatePreview(false,0);
    if(pr.remainingMs<=0){state.preRoll=null;audio.currentTime=currentLine().start;audio.playbackRate=Number($('#speed').value);state.previewKey='__force__';renderAll();syncPlayButton();audio.play().catch(e=>toast('浏览器未能播放音频：'+e.message,true));}
    raf=requestAnimationFrame(tick);return;
  }
  const fps=project.fps,t=audio.currentTime,fi=Math.max(0,Math.min(project.durationFrames-1,Math.floor(t*fps+1e-6)));
  ui.clock.textContent=fmt(t);ui.fclock.textContent='f'+String(fi).padStart(4,'0');if(document.activeElement!==ui.seek)ui.seek.value=Math.min(t,project.durationFrames/fps-1/fps).toFixed(3);
  updatePreview(false,fi);updateOverviewPlayhead();
  if(!audio.paused&&t>=currentLine().end-.008&&$('#loop').checked&&(playIntent==='review'||state.mode==='mark'||state.mode==='coarse')){beginTimedPlayback(state.mode,playIntent);}
  // 关闭“循环本段”即自由试听：从当前进度一直播放到音频真正结束，不强制拉回本段。
  raf=requestAnimationFrame(tick);
}
function updatePreview(force=false,fi=null){
  if(!project)return;const line=currentLine();const fps=project.fps;const t=audio.currentTime;if(fi===null)fi=Math.max(0,Math.min(project.durationFrames-1,Math.floor(t*fps+1e-6)));
  ui.seek.max=(project.durationFrames/fps-1/fps).toFixed(6);ui.dur.textContent=fmt(t)+' / '+fmt(project.durationFrames/fps);
  const stage=$('#stage');if(state.preRoll){stage.classList.add('preroll');ui.preview.innerHTML='';state.previewPrev=new Set();ui.empty.className='stage-empty preroll';ui.empty.innerHTML=`<strong>${Math.max(0,state.preRoll.remainingMs/1000).toFixed(1)} 秒</strong>先听空白 · 倒计时结束才显示歌词并可以打点`;ui.empty.style.display='block';return;}
  stage.classList.remove('preroll');ui.empty.className='stage-empty';ui.empty.textContent='按 P 播放，听声音出现的时刻点击对应方格';
  const visible=line.groups.filter(g=>g.frame!==null&&g.frame<=fi);const key=line.id+'|'+visible.map(g=>g.id+':'+g.frame).join(',');
  if(force||key!==state.previewKey){state.previewKey=key;ui.preview.innerHTML='';
    for(const g of visible){const span=document.createElement('span');const strength=g.strength??(g.heavy?3:2);span.className='pv-group force-'+strength+(g.heavy?' keyword':'');span.style.setProperty('--font-scale',String(normalizeFontScale(g.fontScale)));const isNew=!force&&state.previewPrev&&!state.previewPrev.has(g.id)&&!audio.paused;for(const c of g.chars){const s=document.createElement('span');s.className='pv-char'+(g.bold!==false?' bold':'')+(g.red?' accent':'')+(isNew?' just':'');s.textContent=c.ch;span.appendChild(s);}ui.preview.appendChild(span);}
    state.previewPrev=new Set(visible.map(g=>g.id));
  }
  ui.empty.style.display=visible.length?'none':'block';
}

async function save(){await saveToProject('manual');}
function downloadJSON(){
  const blob=new Blob([JSON.stringify(manualObject(),null,2)+'\n'],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=(project.id||'manual-cues')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);toast('已下载手动时间表');
}
async function init(){
  try{
    const r=await fetch('/api/project');if(!r.ok)throw Error('无法载入项目数据');const d=await r.json();project=d.project;
    document.title=project.title;$('#project-subtitle').textContent=project.subtitle||'正文纸 · 逐字卡点';$('#duration-label').textContent='00:00.000 / '+fmt(project.durationFrames/project.fps);
    const bounds=rawBounds(d.baseline,project.fps,project.durationFrames);
    baselineLines=normalize(d.baseline,bounds,new Set(project.editable),project.fps);
    state.lines=clone(baselineLines);state.saved=d.saved||null;
    let restoredDraft=false;
    try{const raw=localStorage.getItem(workingKey());if(raw){const draft=JSON.parse(raw);if(draft.baselineId===project.baselineId&&restoreSaved(draft.manual,true)){state.dirty=true;restoredDraft=true;}}}catch(_){}
    if(!restoredDraft){state.lines=clone(baselineLines);if(!restoreSaved(state.saved,true))state.saved=null;}
    if(!restoredDraft&&state.saved&&state.saved.recoveredDraft)state.dirty=true;
    let storedLead={};try{const rawLead=localStorage.getItem(leadPrefsKey());if(rawLead)storedLead=JSON.parse(rawLead)||{};}catch(_){}
    for(const l of state.lines){const v=Number(storedLead[l.id]);l.leadIn=Number.isFinite(v)?Math.max(0,Math.min(15,v)):DEFAULT_LEAD_IN;}
    setInitialBounds(state.lines);syncLeadInput();
    ui.seek.min=0;renderAll();seekLineStart();savePill();requestAnimationFrame(tick);
    window.__tapper={state,audio,currentLine,stampGroup,startRecording,startCoarse,coarseTap,playReview,mergeSelection,splitSelection,nudge,toggleLineLock,manualObject,renderOverview,openOverview,closeOverview,openResetConfirm,closeResetConfirm};
  }catch(e){document.body.innerHTML='<div style="padding:40px;color:#fff"><h2>载入失败</h2><p>'+e.message+'</p></div>';console.error(e);}
}
$('#btn-save').addEventListener('click',save);$('#btn-export').addEventListener('click',downloadJSON);$('#btn-overview').addEventListener('click',openOverview);$('#overview-close').addEventListener('click',closeOverview);$('#overview-modal').addEventListener('click',e=>{if(e.target===$('#overview-modal'))closeOverview();});
$('#btn-reset').addEventListener('click',openResetConfirm);$('#reset-cancel').addEventListener('click',closeResetConfirm);$('#reset-confirm').addEventListener('click',()=>{closeResetConfirm();resetToBaseline();});$('#reset-modal').addEventListener('click',e=>{if(e.target===$('#reset-modal'))closeResetConfirm();});
$('#btn-merge').addEventListener('click',mergeSelection);$('#btn-split').addEventListener('click',splitSelection);$('#btn-clear-sel').addEventListener('click',()=>{state.selection.clear();renderPaper();});
$('#btn-nudge-minus').addEventListener('click',()=>nudge(-1));$('#btn-nudge-plus').addEventListener('click',()=>nudge(1));$('#btn-undo').addEventListener('click',undo);
$('#btn-record').addEventListener('click',startRecording);$('#btn-coarse').addEventListener('click',startCoarse);$('#tap-pad').addEventListener('pointerdown',e=>{e.preventDefault();$('#tap-pad').classList.add('hit');setTimeout(()=>$('#tap-pad').classList.remove('hit'),110);coarseTap();});$('#btn-review').addEventListener('click',()=>playReview($('#loop').checked));$('#btn-play').addEventListener('click',togglePlay);
$('#btn-back').addEventListener('click',()=>{audio.currentTime=Math.max(0,audio.currentTime-1);updatePreview(true);});$('#btn-forward').addEventListener('click',()=>{audio.currentTime=Math.min(project.durationFrames/project.fps-1/project.fps,audio.currentTime+1);updatePreview(true);});
ui.seek.addEventListener('input',()=>{audio.currentTime=Number(ui.seek.value);state.previewKey='__force__';updatePreview(true);});
$('#speed').addEventListener('change',e=>{audio.playbackRate=Number(e.target.value);$('#speed-badge').textContent=Number(e.target.value).toFixed(2)+'×';});
volumeSlider.addEventListener('input',applyMonitorVolume);
$('#lead-minus').addEventListener('click',()=>setLeadIn(getLead()-0.5));$('#lead-plus').addEventListener('click',()=>setLeadIn(getLead()+0.5));$('#lead-zero').addEventListener('click',()=>setLeadIn(0));$('#lead-seconds').addEventListener('change',e=>setLeadIn(e.target.value));
document.querySelectorAll('.strength-btn').forEach(b=>b.addEventListener('click',()=>{const n=Number(b.dataset.strength);setGroupStyle({strength:n},'出场力度：'+b.textContent);}));
$('#style-bold').addEventListener('change',e=>setGroupStyle({bold:e.target.checked},e.target.checked?'加粗：开':'加粗：关'));
$('#style-red').addEventListener('change',e=>setGroupStyle({red:e.target.checked},e.target.checked?'标红／强调色：开':'标红／强调色：关'));
$('#style-font-scale').addEventListener('change',e=>{const pct=Math.max(60,Math.min(160,Number(e.target.value)||100));setGroupStyle({fontScale:pct/100},'字体大小：'+pct+'%');});
$('#style-font-reset').addEventListener('click',()=>setGroupStyle({fontScale:1},'字体大小：100%'));

audio.addEventListener('ended',syncPlayButton);
window.addEventListener('pointermove',onLongPressMove,{passive:false});
window.addEventListener('pointerup',onLongPressEnd);
window.addEventListener('pointercancel',cancelLongPress);
window.addEventListener('keydown',e=>{
  if(!$('#reset-modal').hidden){if(e.key==='Escape'){e.preventDefault();closeResetConfirm();}return;}
  if(!$('#overview-modal').hidden){if(e.key==='Escape'){e.preventDefault();closeOverview();}return;}
  if(['INPUT','SELECT','TEXTAREA'].includes(document.activeElement.tagName)){if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&document.activeElement.type==='number')return;else if(!((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'))return;}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();undo();return;}
  if(e.code==='Space'){e.preventDefault();if(state.mode==='coarse'){if(e.repeat)return;coarseTap();}else if(state.mode==='mark'){if(!e.repeat){const n=pendingGroups()[0];if(n)stampGroup(n.id);}}else togglePlay();return;}
  if(e.key.toLowerCase()==='p'){e.preventDefault();togglePlay();return;}
  if(e.key==='Escape'&&(state.mode==='mark'||state.mode==='coarse')){e.preventDefault();stopRecording();return;}
  if(e.key==='ArrowLeft'){e.preventDefault();if(state.selection.size===1)nudge(-1);return;}
  if(e.key==='ArrowRight'){e.preventDefault();if(state.selection.size===1)nudge(1);return;}
});
window.addEventListener('beforeunload',e=>{if(state.dirty){e.preventDefault();e.returnValue='';}});
window.addEventListener('pagehide',e=>{if(e.persisted||!state.dirty||!project)return;try{const body=new Blob([JSON.stringify(manualObject())],{type:'application/json'});if(navigator.sendBeacon)navigator.sendBeacon('/api/autosave',body);else fetch('/api/autosave',{method:'POST',headers:{'Content-Type':'application/json'},body,keepalive:true});localStorage.removeItem(workingKey());}catch(_){}});
init();
})();
