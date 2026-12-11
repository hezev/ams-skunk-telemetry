(()=>{
  const q=s=>document.querySelector(s), qa=s=>[...document.querySelectorAll(s)];
  const state={compareBest:null,compareOwnBests:[],laps:[],pilots:[],selectedId:null,selectedDetail:null,cache:new Map(),isCoach:false,analysisLap:null,analysisRef:null,analysisResult:null,miniCount:20,compareTimer:null,compareProgress:0,compareReplayTime:0,compareSpeed:1,compareDetailA:null,compareDetailB:null,compareLapA:null,compareLapB:null,engineerReport:null};

  let accessRevision=0,selectionRevision=0,compareRevision=0;
  const compareTrack=()=>window.AMSCompareTrack||(window.AMSCompareTrack=AMSTrack.createContext('compare'));
  const tl=(pt,en)=>window.AMSi18n?.getLanguage?.()==="en"?en:pt,locale=()=>tl("pt-PT","en-GB");
  const escapeText=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

  async function coachFlag(token){
    try{
      const rows=await AMSSupabase.request("/rest/v1/rpc/ams_is_coach",{token,method:"POST",body:{}});
      return rows===true || rows==="true";
    }catch{return false;}
  }

  async function visiblePilots(token,isCoach){
    try{
      if(isCoach){
        return await AMSSupabase.request("/rest/v1/rpc/ams_coach_pilots",{token,method:"POST",body:{}})||[];
      }
      const qs=new URLSearchParams({select:"id,pilot_name,team,created_at",id:"eq."+AMSAuth.user.id,limit:"1"});
      const own=await AMSSupabase.request("/rest/v1/ams_pilots?"+qs,{token})||[];
      return [...new Map([...own,...(window.AMSTeams?.getMembers()||[])].map(p=>[p.id,p])).values()];
    }catch{return [];}
  }

  async function visibleLaps(token,isCoach){
    const own=isCoach
      ?await AMSSupabase.request("/rest/v1/rpc/ams_coach_laps",{token,method:"POST",body:{}})||[]
      :await AMSSupabase.getLaps(token,AMSAuth.user.id)||[];
    return window.AMSTeams?AMSTeams.augmentLaps(token,own):own;
  }

  const fmtLap=ms=>{
    if(ms===null || ms===undefined || ms==="") return "—";
    const n=Number(ms); if(!Number.isFinite(n) || n<=0) return "—";
    const m=Math.floor(n/60000), s=(n-m*60000)/1000;
    return m+":"+s.toFixed(3).padStart(6,"0");
  };

  function switchView(id){
    qa(".view").forEach(v=>v.classList.toggle("active",v.id===id));
    qa("#mainNav button").forEach(b=>b.classList.toggle("active",b.dataset.view===id));
    requestAnimationFrame(()=>AMSCharts.drawAll());
  }

  qa("#mainNav button").forEach(btn=>btn.addEventListener("click",()=>switchView(btn.dataset.view)));

  function setText(id,value){const e=document.getElementById(id); if(e)e.textContent=value;}

  function groupSessions(laps){
    const m=new Map();
    for(const l of laps){
      const raw=l.session_id||[l.pilot_id,l.simulator,l.circuit,l.car,l.completed_at?.slice(0,10)].join("|");
      const k=l.pilot_id&&l.pilot_id!==AMSAuth.user?.id?l.pilot_id+"|"+raw:raw;
      if(!m.has(k))m.set(k,{id:k,sim:l.simulator,track:l.circuit,car:l.car,pilot_id:l.pilot_id,laps:[],last:null,best:null});
      const s=m.get(k); s.laps.push(l);
      if(Number.isFinite(Number(l.lap_time_ms))&&(s.best===null||Number(l.lap_time_ms)<s.best))s.best=Number(l.lap_time_ms);
      const d=l.completed_at?new Date(l.completed_at):null; if(d&&(!s.last||d>s.last))s.last=d;
    }
    return [...m.values()].sort((a,b)=>(b.last?.getTime()||0)-(a.last?.getTime()||0));
  }

  // Explicit, read-only session context for Setup Lab. No access token,
  // raw telemetry, pilot credentials or synthetic garage parameters exposed.
  function publishSetupSessions(){
    const sessions=groupSessions(state.laps).map(x=>({
      id:String(x.id),simulator:String(x.sim||""),track:String(x.track||""),car:String(x.car||""),
      lapCount:x.laps.length,bestLapMs:Number.isFinite(x.best)?x.best:null,
      lastAt:x.last?.toISOString()||null
    }));
    document.dispatchEvent(new CustomEvent("ams-setup-sessions",{detail:{sessions}}));
  }

  function pilotName(id){
    return state.pilots.find(p=>p.id===id)?.pilot_name || (id===AMSAuth.user?.id ? (AMSAuth.user?.user_metadata?.pilot_name||"Tu") : "Piloto AMS");
  }

  function renderLaps(){
    const body=q("#lapsBody"); if(!body)return; body.innerHTML="";
    if(!state.laps.length){body.innerHTML='<tr><td colspan="7" class="empty-cloud">Nenhuma volta encontrada.</td></tr>';return;}
    for(const l of state.laps){
      const tr=document.createElement("tr"); tr.dataset.lapId=l.id; tr.className="cloud-lap-row"+(l.id===state.selectedId?" focus-row":"");
      tr.innerHTML=`<td><strong>${l.lap_number??"—"}</strong><small class="team-lap-owner">${escapeText(pilotName(l.pilot_id))}</small></td><td><strong>${fmtLap(l.lap_time_ms)}</strong></td><td>${escapeText(l.circuit||"—")}</td><td>${escapeText(l.car||"—")}</td><td><small>${escapeText(l.session_id||"—")}</small></td><td>${l.completed_at?new Date(l.completed_at).toLocaleString(locale()):"—"}</td><td>${l.verified?"VERIFIED":"RECORDED"}</td>`;
      tr.addEventListener("click",()=>selectLap(l.id,true));
      body.appendChild(tr);
    }
  }

  function renderSessions(){
    const body=q("#sessionsBody"); if(!body)return; body.innerHTML="";
    const sessions=groupSessions(state.laps);
    if(!sessions.length){body.innerHTML='<tr><td colspan="7" class="empty-cloud">Sem sessões gravadas.</td></tr>';return;}
    for(const s of sessions){
      const tr=document.createElement("tr");
      tr.innerHTML=`<td>${s.last?s.last.toLocaleDateString(locale()):"—"}</td><td>${escapeText(s.sim||"—")}</td><td>${escapeText(s.track||"—")}</td><td>${escapeText(s.car||"—")}</td><td>${s.laps.length}</td><td><strong>${fmtLap(s.best)}</strong></td><td><span class="status done">Complete</span></td>`;
      tr.addEventListener("click",()=>{const best=s.laps.filter(l=>Number(l.lap_time_ms)>0).sort((a,b)=>a.lap_time_ms-b.lap_time_ms)[0]; if(best)selectLap(best.id,true);});
      body.appendChild(tr);
    }
  }

  let recordsBound=false,recordsFilter=()=>{};
  function renderRecords(){
    const board=state.publicBoard||{records:[],progression:[],career:[]};
    const body=q("#recordsBody"),progression=q("#progressionBody"),career=q("#careerBody");
    if(!body||!progression||!career)return;
    const records=Array.isArray(board.records)?board.records:[];
    const sims=q("#recordSimulator");
    if(sims){
      const chosen=sims.value;
      const names=[...new Set(records.map(r=>r.simulator).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
      sims.replaceChildren(new Option("Todos",""));
      for(const name of names)sims.add(new Option(name,name));
      sims.value=names.includes(chosen)?chosen:"";
    }
    const cell=(tr,value,strong=false)=>{
      const td=document.createElement("td");if(strong){const s=document.createElement("strong");s.textContent=String(value);td.append(s);}else td.textContent=String(value);tr.append(td);
    };
    const empty=(target,cols,message)=>{target.replaceChildren();const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=cols;td.className="empty-cloud";td.textContent=message;tr.append(td);target.append(tr);};
    const showRecords=()=>{
      const needle=(q("#recordSearch")?.value||"").trim().toLocaleLowerCase("pt-PT");
      const simulator=sims?.value||"";
      const filtered=records.filter(r=>(!simulator||r.simulator===simulator)&&(!needle||[r.circuit,r.car,r.pilot_name,r.simulator].some(v=>String(v||"").toLocaleLowerCase("pt-PT").includes(needle))));
      body.replaceChildren();
      for(const r of filtered){const tr=document.createElement("tr");cell(tr,r.circuit||"—");cell(tr,r.car||"—");cell(tr,r.simulator||"—");cell(tr,fmtLap(r.lap_time_ms),true);cell(tr,r.pilot_name||"Piloto AMS");body.append(tr);}
      if(!filtered.length)empty(body,5,records.length?"Nenhum recorde corresponde ao filtro.":"Ainda não existem recordes visíveis para ti.");
    };
    showRecords();
    const ranking=(target,rows,mode)=>{
      target.replaceChildren();
      rows.forEach((r,i)=>{
        const tr=document.createElement("tr");cell(tr,i+1);cell(tr,r.pilot_name||"Piloto AMS",true);
        if(mode==="progress"){cell(tr,Number(r.improvement_pct||0).toFixed(2)+"%");cell(tr,Number(r.seconds_gained||0).toFixed(3)+" s");cell(tr,r.comparable_combos||0);}
        else{cell(tr,r.records||0);cell(tr,r.tracks||0);cell(tr,r.total_laps||0);}
        target.append(tr);
      });
      if(!rows.length)empty(target,5,mode==="progress"?"Sem pilotos com duas voltas comparáveis.":"Sem pilotos com voltas registadas.");
    };
    ranking(progression,Array.isArray(board.progression)?board.progression:[],"progress");
    ranking(career,Array.isArray(board.career)?board.career:[],"career");
    recordsFilter=showRecords;
    if(!recordsBound){recordsBound=true;q("#recordSearch")?.addEventListener("input",()=>recordsFilter());sims?.addEventListener("change",()=>recordsFilter());}
    setText("recordsStatus",tl(`${records.length} recordes por pista e carro · tu, a tua equipa e voltas partilhadas`,`${records.length} records by track and car · you, your team and shared laps`));
  }

  async function loadPublicRecords(token){
    const revision=accessRevision;
    try{
      const data=await AMSSupabase.request("/rest/v1/rpc/ams_public_record_board",{token,method:"POST",body:{}});
      if(revision!==accessRevision)return;
      state.publicBoard=data||{records:[],progression:[],career:[]};
      renderRecords();
    }catch(err){
      console.warn("AMS global records:",err);
      setText("recordsStatus",tl("Não foi possível obter os recordes. Verifica a ligação.","Could not load records. Check your connection."));
    }
  }

  function renderDriver(){
    const own=state.laps.filter(l=>l.pilot_id===AMSAuth.user?.id);
    const sessions=groupSessions(own).length,timed=own.filter(l=>Number(l.lap_time_ms)>0);
    const tracks=new Set(own.map(l=>l.circuit).filter(Boolean)).size;
    const ordered=timed.sort((a,b)=>new Date(a.completed_at)-new Date(b.completed_at));
    const best=new Map(); let improvements=0;
    for(const l of ordered){
      const k=[l.simulator,l.circuit,l.car].join("|"), t=Number(l.lap_time_ms);
      if(!best.has(k)){best.set(k,t); improvements++;}
      else if(t<best.get(k)){best.set(k,t); improvements++; }
    }
    setText("driverSessions",sessions); setText("driverLaps",own.length); setText("driverTracks",tracks); setText("driverPBs",improvements);
  }

  function fillReferenceSelector(keep=false){
    const e=q("#telemetryReferenceSelect");if(!e)return;const prior=e.value;
    const current=state.laps.find(l=>l.id===state.selectedId)||state.selectedDetail;
    const compatible=state.laps
      .filter(l=>current&&l.id!==state.selectedId&&Number(l.lap_time_ms)>0&&l.simulator===current.simulator&&l.circuit===current.circuit&&l.car===current.car)
      .sort((a,b)=>Number(a.lap_time_ms)-Number(b.lap_time_ms));
    e.innerHTML='<option value="">Sem referência</option>'+compatible.map(l=>`<option value="${escapeText(l.id)}">#${l.lap_number??"—"} · ${fmtLap(l.lap_time_ms)} · ${escapeText(pilotName(l.pilot_id))}</option>`).join("");
    if(keep&&prior&&compatible.some(l=>String(l.id)===prior))e.value=prior;else if(compatible.length)e.value=compatible[0].id;
  }

  function fillEngineerSessionSelector(){
    const e=q("#engineerSessionSelect");if(!e)return;
    const sessions=groupSessions(state.laps);
    const current=e.value;
    e.innerHTML=sessions.map(s=>`<option value="${escapeText(s.id)}">${s.last?s.last.toLocaleDateString(locale()):"—"} · ${escapeText(s.track||"—")} · ${escapeText(s.car||"—")} · ${s.laps.length} laps · ${escapeText(pilotName(s.pilot_id))}</option>`).join("");
    if(current&&sessions.some(s=>String(s.id)===String(current)))e.value=current;
    else if(sessions[0])e.value=sessions[0].id;
    window.AMSEngineerReplay?.setLaps(sessions.find(s=>String(s.id)===String(e.value))?.laps||[]);
    setText("engineerStatus",(sessions.find(s=>String(s.id)===String(e.value))?.laps.length||0)>=2?"Pronto para analisar":"São necessárias pelo menos duas voltas na mesma sessão para analisar");
  }

  function fillSelectors(){
    const options=state.laps.map(l=>`<option value="${escapeText(l.id)}">#${l.lap_number??"—"} · ${fmtLap(l.lap_time_ms)} · ${escapeText(l.circuit||"")} · ${escapeText(l.car||"")} · ${escapeText(pilotName(l.pilot_id))}</option>`).join("");
    const priorA=q("#compareLapA")?.value,priorB=q("#compareLapB")?.value;
    for(const id of ["telemetryLapSelect","compareLapA"]){const e=document.getElementById(id);if(e)e.innerHTML=options;}
    if(state.selectedId){const t=q("#telemetryLapSelect");if(t)t.value=state.selectedId;}
    const own=state.laps.filter(l=>l.pilot_id===AMSAuth.user?.id&&Number(l.lap_time_ms)>0);
    own.sort((a,b)=>Date.parse(b.completed_at||0)-Date.parse(a.completed_at||0));
    const a=q("#compareLapA"),b=q("#compareLapB");
    if(a){a.innerHTML=own.map(l=>`<option value="${escapeText(l.id)}">#${l.lap_number??"—"} · ${fmtLap(l.lap_time_ms)} · ${escapeText(l.circuit||"")} · ${escapeText(l.car||"")} · ${escapeText(pilotName(l.pilot_id))}</option>`).join("");if(priorA&&own.some(l=>String(l.id)===priorA))a.value=priorA;else if(own[0])a.value=own[0].id;}
    if(b)b.innerHTML='<option value="">A carregar melhor volta disponível…</option>';
    void refreshCommunityReference(priorB);
    fillReferenceSelector(true);
    fillEngineerSessionSelector();
  }

  async function loadComparePersonalBests(token){
    const revision=accessRevision;
    try{
      const rows=await AMSSupabase.getBestLaps(token,AMSAuth.user?.id);
      if(revision!==accessRevision)return;
      state.compareOwnBests=(rows||[]).filter(l=>Number(l.lap_time_ms)>0);
      await refreshCommunityReference();
    }catch(err){console.warn("AMS Compare personal bests:",err);}
  }

  async function refreshCommunityReference(preferred=null){
    const a=q("#compareLapA"),b=q("#compareLapB");
    const revision=accessRevision,chosen=a?.value;
    const current=()=>revision===accessRevision&&chosen===a?.value;
    const own=state.laps.find(l=>String(l.id)===String(a?.value)&&l.pilot_id===AMSAuth.user?.id)||state.compareOwnBests.find(l=>`best:${l.id}`===String(a?.value));
    if(!b)return;
    b.innerHTML='<option value="">A carregar melhor volta disponível…</option>';
    if(!own){b.innerHTML='<option value="">Sem volta do piloto</option>';return;}
    const compatible=state.laps.filter(l=>l.id!==own.id&&l.simulator===own.simulator&&l.circuit===own.circuit&&l.car===own.car&&Number(l.lap_time_ms)>0).sort((x,y)=>Number(x.lap_time_ms)-Number(y.lap_time_ms));
    const localOptions=compatible.map(l=>`<option value="${escapeText(l.id)}">#${l.lap_number??"—"} · ${fmtLap(l.lap_time_ms)} · ${escapeText(l.circuit||"")} · ${escapeText(pilotName(l.pilot_id))}</option>`);
    const token=await AMSAuth.token();
    if(!current())return;
    if(!token){
      b.innerHTML=localOptions.join("")||'<option value="">Sem outra volta compatível</option>';
      if(preferred&&[...b.options].some(o=>o.value===preferred))b.value=preferred;
      return;
    }
    try{
      // RLS permits the pilot's own best laps and explicitly shared community laps.
      const qparams=new URLSearchParams({select:"id,pilot_id,simulator,circuit,car,lap_time_ms,shared",simulator:"eq."+own.simulator,circuit:"eq."+own.circuit,car:"eq."+own.car,order:"lap_time_ms.asc",limit:"1"});
      const results=await AMSSupabase.request("/rest/v1/ams_best_laps?"+qparams,{token});
      if(!current())return;
      if(revision!==accessRevision)return;
      const first=results?.find(l=>Number(l.lap_time_ms)>0);
      state.compareBest=first||null;
      const cloudOption=first?`<option value="best:${escapeText(first.id)}">${fmtLap(first.lap_time_ms)} · ${first.shared?"Community":"Melhor cloud"} · ${escapeText(own.circuit)}</option>`:"";
      b.innerHTML=[...localOptions,cloudOption].filter(Boolean).join("")||'<option value="">Sem outra volta compatível</option>';
      if(preferred&&[...b.options].some(o=>o.value===preferred))b.value=preferred;
    }catch(err){
      console.warn("AMS Compare community reference:",err);
      b.innerHTML=localOptions.join("")||'<option value="">Referência indisponível</option>';
      if(preferred&&[...b.options].some(o=>o.value===preferred))b.value=preferred;
    }
  }

  async function detail(id){
    if(!id)return null;
    const revision=accessRevision;
    if(String(id).startsWith("local:"))return AMSSupabase.getLapTelemetry(null,id);
    if(state.cache.has(id))return state.cache.get(id);
    if(String(id).startsWith("best:")){
      const token=await AMSAuth.token();if(!token)return null;
      const rows=await AMSSupabase.request("/rest/v1/ams_best_laps?"+new URLSearchParams({select:"*",id:"eq."+String(id).slice(5),limit:"1"}),{token});
      if(revision!==accessRevision)return null;
      const best=await AMSSupabase.hydrateLap(rows?.[0]||null,token);
      if(revision!==accessRevision)return null;
      if(best?.pilot_id===AMSAuth.user?.id)state.cache.set(id,best);
      return best;
    }
    const token=await AMSAuth.token(); if(!token)return null;
    let d=null;
    if(state.isCoach){
      const rows=await AMSSupabase.request("/rest/v1/rpc/ams_coach_lap_detail",{token,method:"POST",body:{target_id:id}});
      d=await AMSSupabase.hydrateLap(rows?.[0]||null,token);
    }else{
      d=await AMSSupabase.getLapTelemetry(token,id);
    }
    if(revision!==accessRevision)return null;
    if(d?.pilot_id===AMSAuth.user?.id)state.cache.set(id,d);
    return d;
  }

  let engineerAnalysisRevision=0;
  async function analyzeEngineerSession(){
    const select=q("#engineerSessionSelect");
    const session=groupSessions(state.laps).find(s=>String(s.id)===String(select?.value));
    if(!session){setText("engineerStatus","Sessão não encontrada");return;}
    const selectedSession=String(session.id);
    const revision=++engineerAnalysisRevision;
    const stillSelected=()=>revision===engineerAnalysisRevision&&String(select?.value)===selectedSession;

    const btn=q("#engineerAnalyzeBtn");
    if(btn){btn.disabled=true;btn.textContent="A ANALISAR…";}
    state.engineerReport=null;
    AMSEngineer.render({ok:false,reason:"A carregar voltas e evidência…"});

    try{
      const candidates=[...session.laps]
        .filter(l=>Number.isFinite(Number(l.lap_time_ms))&&Number(l.lap_time_ms)>0)
        .sort((a,b)=>new Date(a.completed_at||0)-new Date(b.completed_at||0))
        .slice(-20);
      const details=(await Promise.all(candidates.map(l=>detail(l.id)))).filter(Boolean);
      if(!stillSelected())return;
      if(details.length<2){
        const report={ok:false,reason:"São necessárias pelo menos duas voltas completas com telemetria."};
        state.engineerReport=null;
        AMSEngineer.render(report);
        document.dispatchEvent(new CustomEvent("ams-setup-engineer-evidence",{detail:{sessionId:String(session.id),report}}));
        return;
      }

      const engineerTrack=window.AMSEngineerTrack||(window.AMSEngineerTrack=AMSTrack.createContext('engineer'));
      await engineerTrack.load(session.track||"","",details[0]?.telemetry||[]);
      if(!stillSelected())return;
      const report=AMSEngineer.analyze(details,{
        minisectors:20,
        trackLengthM:Number(engineerTrack.reference?.lengthM)||null,
        track:engineerTrack,
        session
      });
      state.engineerReport=report;
      AMSEngineer.render(report);
      document.dispatchEvent(new CustomEvent("ams-setup-engineer-evidence",{detail:{sessionId:String(session.id),report}}));
    }catch(err){
      if(!stillSelected())return;
      console.warn("AMS engineer:",err);
      const report={ok:false,reason:tl("Erro na análise: ","Analysis error: ")+String(err.message||err)};
      state.engineerReport=null;
      AMSEngineer.render(report);
      document.dispatchEvent(new CustomEvent("ams-setup-engineer-evidence",{detail:{sessionId:String(session.id),report}}));
    }finally{
      if(btn){btn.disabled=false;btn.textContent="Analyse Session";}
    }
  }

  function updateWorkspace(){
    const d=state.selectedDetail, samples=d?.telemetry||[];
    setText("workspaceTrack",d?`${d.circuit} · ${d.car}`:"Sem volta selecionada");
    setText("workspaceTiming",d?tl(`Volta #${d.lap_number??"—"} · ${fmtLap(d.lap_time_ms)}`,`Lap #${d.lap_number??"—"} · ${fmtLap(d.lap_time_ms)}`):"Sem volta selecionada");
    const n=samples.length.toLocaleString(locale()),c=samples.length?Object.keys(samples[0]).length:0;
    setText("workspaceTelemetry",d?tl(`${n} amostras · ${c} canais`,`${n} samples · ${c} channels`):"Sem volta selecionada");
  }

  function maxFinite(samples,key,absolute=false){
    const vals=(samples||[]).map(s=>Number(s?.[key])).filter(Number.isFinite);
    if(!vals.length)return null;
    return absolute?Math.max(...vals.map(Math.abs)):Math.max(...vals);
  }

  function updateTelemetrySummary(d){
    const s=d?.telemetry||[];
    const first=s[0],last=s[s.length-1];
    const fuelUsed=Number(first?.fuel)-Number(last?.fuel);
    setText("telemetryLapTime",fmtLap(d?.lap_time_ms));
    const maxSpeed=maxFinite(s,"speed");
    setText("telemetryMaxSpeed",maxSpeed===null?"—":maxSpeed.toFixed(1)+" km/h");
    const maxRpm=maxFinite(s,"rpm");
    setText("telemetryMaxRpm",maxRpm===null?"—":Math.round(maxRpm).toLocaleString(locale()));
    setText("telemetryFuelUsed",Number.isFinite(fuelUsed)&&fuelUsed>=0?fuelUsed.toFixed(2)+" L":"—");
    const lat=maxFinite(s,"gLat",true),lng=maxFinite(s,"gLong",true);
    setText("telemetryPeakLatG",lat===null?"—":lat.toFixed(2)+" g");
    setText("telemetryPeakLongG",lng===null?"—":lng.toFixed(2)+" g");
  }

  function updateReplayDerived(d){
    updateTelemetrySummary(d);
  }

  const fmtSec=v=>Number.isFinite(Number(v))?Number(v).toFixed(3)+"s":"—";
  const fmtDelta=v=>{
    if(!Number.isFinite(Number(v)))return "—";
    const n=Number(v);return (n>=0?"+":"")+n.toFixed(3)+"s";
  };
  const fmtNum=(v,d=1,suffix="")=>Number.isFinite(Number(v))?Number(v).toFixed(d)+suffix:"—";
  const fmtPair=(a,b,d=1,suffix="")=>{
    const av=Number.isFinite(Number(a))?Number(a).toFixed(d):"—";
    const bv=Number.isFinite(Number(b))?Number(b).toFixed(d):"—";
    return av+" / "+bv+(suffix?" "+suffix:"");
  };

  function renderAnalysisCursor(progress){
    if(progress===null||progress===undefined||!state.analysisLap){
      for(const id of ["cursorPosition","cursorTimeA","cursorTimeB","cursorTimeDelta","cursorSpeed","cursorBrake","cursorThrottle","cursorGear"])setText(id,"—");
      return;
    }
    const v=AMSAnalysis.cursorValues(state.analysisLap,state.analysisRef,progress);
    setText("cursorPosition",(v.p*100).toFixed(1)+"%");
    setText("cursorTimeA",fmtSec(v.ta));
    setText("cursorTimeB",fmtSec(v.tb));
    setText("cursorTimeDelta",fmtDelta(v.delta));
    setText("cursorSpeed",fmtPair(v.a.speed,v.b.speed,1,"km/h"));
    setText("cursorBrake",fmtPair(v.a.brake,v.b.brake,0,"%"));
    setText("cursorThrottle",fmtPair(v.a.throttle,v.b.throttle,0,"%"));
    setText("cursorGear",(Number.isFinite(v.a.gear)?Math.round(v.a.gear):"—")+" / "+(Number.isFinite(v.b.gear)?Math.round(v.b.gear):"—"));
    AMSTrack.setAnalysisPosition(progress);
    AMSTrack.setTrajectoryPosition(progress);
    AMSTrack.setTrajectoryCoachingPosition(progress);
  }

  function zoneClass(delta){
    if(!Number.isFinite(Number(delta)))return "";
    return Number(delta)>0.003?"loss-cell":Number(delta)<-0.003?"gain-cell":"neutral-cell";
  }

  function renderSectorAnalysis(rows){
    const body=q("#sectorAnalysisBody");if(!body)return;body.innerHTML="";
    for(const z of rows||[]){
      const tr=document.createElement("tr");
      tr.innerHTML=`<td><strong>S${z.index}</strong></td>
        <td>${(z.start*100).toFixed(1)}–${(z.end*100).toFixed(1)}%</td>
        <td>${fmtSec(z.a?.time)}</td>
        <td>${fmtSec(z.b?.time)}</td>
        <td class="${zoneClass(z.delta)}"><strong>${fmtDelta(z.delta)}</strong></td>
        <td>${fmtNum(z.a?.minSpeed,1)} / ${fmtNum(z.a?.maxSpeed,1)} km/h</td>
        <td>${fmtNum(z.a?.peakBrake,0,"%")}</td>
        <td>${fmtNum(z.a?.avgThrottle,0,"%")}</td>`;
      body.appendChild(tr);
    }
  }

  function setZoomWindow(start,end){
    let a=Math.max(0,Math.min(100,Number(start))),b=Math.max(0,Math.min(100,Number(end)));
    if(!Number.isFinite(a))a=0;if(!Number.isFinite(b))b=100;
    if(b-a<1){if(a<=98)b=a+1;else a=b-1;}
    const zs=q("#zoomStart"),ze=q("#zoomEnd");
    if(zs)zs.value=String(Math.round(a));if(ze)ze.value=String(Math.round(b));
    setText("zoomStartText",Math.round(a)+"%");setText("zoomEndText",Math.round(b)+"%");
    AMSCharts.setZoom(a/100,b/100);
  }

  function renderMiniSectors(rows){
    const body=q("#miniSectorBody");if(!body)return;body.innerHTML="";
    for(const z of rows||[]){
      const tr=document.createElement("tr");tr.className="mini-sector-row";tr.title="Clicar para ampliar este minissetor";
      tr.innerHTML=`<td><strong>MS${z.index}</strong></td>
        <td>${(z.start*100).toFixed(1)}–${(z.end*100).toFixed(1)}%</td>
        <td>${fmtSec(z.a?.time)}</td>
        <td>${fmtSec(z.b?.time)}</td>
        <td class="${zoneClass(z.delta)}"><strong>${fmtDelta(z.delta)}</strong></td>
        <td>${fmtNum(z.a?.minSpeed,1)} / ${fmtNum(z.a?.maxSpeed,1)}</td>
        <td>${fmtNum(z.a?.peakBrake,0,"%")}</td>
        <td>${fmtNum(z.a?.avgThrottle,0,"%")}</td>
        <td>${Number.isFinite(z.a?.minGear)?Math.round(z.a.minGear):"—"}–${Number.isFinite(z.a?.maxGear)?Math.round(z.a.maxGear):"—"}</td>`;
      tr.addEventListener("click",()=>setZoomWindow(z.start*100,z.end*100));
      body.appendChild(tr);
    }
  }

  function renderDrivingEvents(events,referenceEvents){
    const body=q("#drivingEventsBody");if(!body)return;body.innerHTML="";
    const length=Number(AMSTrack.reference?.lengthM);
    for(const e of (events||[]).slice(0,40)){
      const ref=AMSAnalysis.nearestEvent(referenceEvents,e.type,e.position);
      let offset="—";
      if(ref&&Number.isFinite(length)){
        let d=ref.position-e.position;if(d>.5)d-=1;if(d<-.5)d+=1;
        offset=(d*length>=0?"+":"")+(d*length).toFixed(0)+" m";
      }else if(ref){
        offset=((ref.position-e.position)*100).toFixed(1)+"%";
      }
      const input=e.type==="brake"?fmtNum(e.peak,0,"%"):fmtNum(e.throttle,0,"%");
      const tr=document.createElement("tr");
      tr.innerHTML=`<td><span class="event-tag ${e.type}">${e.type==="brake"?"BRAKE":"THROTTLE"}</span></td>
        <td>${(e.position*100).toFixed(1)}%</td><td>${fmtNum(e.speed,1," km/h")}</td>
        <td>${input}</td><td>${e.type==="brake"?fmtSec(e.duration):"—"}</td><td>${offset}</td>`;
      tr.addEventListener("click",()=>setZoomWindow(Math.max(0,e.position*100-2),Math.min(100,e.position*100+4)));
      body.appendChild(tr);
    }
    if(!body.children.length)body.innerHTML='<tr><td colspan="6">Sem eventos detetados.</td></tr>';
  }

  async function refreshEngineeringAnalysis(){
    if(!state.selectedDetail)return;
    const revision=accessRevision,selected=state.selectedDetail;
    state.analysisLap=AMSAnalysis.prepareLap(state.selectedDetail);
    const refId=q("#telemetryReferenceSelect")?.value;
    let refDetail=refId?await detail(refId):null;
    if(revision!==accessRevision||selected!==state.selectedDetail)return;
    state.analysisRef=refDetail?AMSAnalysis.prepareLap(refDetail):null;
    if(state.analysisRef&&!AMSAnalysis.compatible(state.analysisLap,state.analysisRef))state.analysisRef=null;

    const events=AMSAnalysis.detectEvents(state.analysisLap);
    const refEvents=state.analysisRef?AMSAnalysis.detectEvents(state.analysisRef):[];
    state.analysisResult=state.analysisRef
      ?AMSAnalysis.compare(state.analysisLap,state.analysisRef,state.miniCount)
      :{compatible:false,profile:[],sectors:AMSAnalysis.zones(state.analysisLap,null,3),minisectors:AMSAnalysis.zones(state.analysisLap,null,state.miniCount),events,referenceEvents:[]};

    AMSCharts.setTelemetry(state.analysisLap.samples);
    AMSCharts.setReference(state.analysisRef?.samples||[],state.analysisResult.profile||[]);

    const refMs=Number(state.analysisRef?.detail?.lap_time_ms);
    const ownMs=Number(state.selectedDetail?.lap_time_ms);
    setText("telemetryReferenceTime",Number.isFinite(refMs)?fmtLap(refMs):"—");
    setText("telemetryLapDelta",Number.isFinite(refMs)&&Number.isFinite(ownMs)?fmtDelta((ownMs-refMs)/1000):"—");
    setText("analysisComparisonStatus",state.analysisRef?"A vs REF · distância sincronizada":"SEM REFERÊNCIA COMPATÍVEL");

    renderSectorAnalysis(state.analysisResult.sectors||[]);
    renderMiniSectors(state.analysisResult.minisectors||[]);
    renderDrivingEvents(events,refEvents);
    AMSTrack.renderAnalysisMap(state.analysisResult.minisectors||[],events);
    AMSTrack.renderTrajectoryCompare(state.analysisLap,state.analysisRef);
    AMSTrack.renderTrajectoryCoaching(state.analysisLap,state.analysisRef);
    // Optional 3D visualization consumes the same validated track/trajectories;
    // keep the 2D map implementation and replay state completely unchanged.
    document.dispatchEvent(new CustomEvent("ams-3d-telemetry-data",{detail:{lap:state.analysisLap,ref:state.analysisRef}}));
    renderAnalysisCursor(0);
  }

  async function selectLap(id,goTelemetry=false){
    const revision=accessRevision,selection=++selectionRevision;
    const d=await detail(id); if(!d||revision!==accessRevision||selection!==selectionRevision)return;
    if(revision!==accessRevision)return;
    state.selectedId=id; state.selectedDetail=d; renderLaps();
    setText("telemetryStatus",tl(`${(d.telemetry||[]).length} amostras`,`${(d.telemetry||[]).length} samples`));
    const sel=q("#telemetryLapSelect"); if(sel)sel.value=id;
    fillReferenceSelector();
    await AMSTrack.load(d.circuit||"","",d.telemetry||[]);
    if(revision!==accessRevision||selection!==selectionRevision)return;
    if(revision!==accessRevision)return;
    updateWorkspace(); updateReplayDerived(d);
    setZoomWindow(0,100);
    await refreshEngineeringAnalysis();
    if(goTelemetry)switchView("telemetry");
  }

  function exportTelemetryCsv(){
    const d=state.selectedDetail,samples=d?.telemetry||[];
    if(!samples.length)return;
    const keys=[...new Set(samples.flatMap(s=>Object.keys(s||{})))];
    const esc=v=>{
      if(v===null||v===undefined)return "";
      const s=String(v);
      return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;
    };
    const rows=[keys.join(","),...samples.map(s=>keys.map(k=>esc(s?.[k])).join(","))];
    const blob=new Blob([rows.join("\n")],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob);
    const a=document.createElement("a");
    a.href=url;
    a.download=`AMS-${(d.circuit||"track").replace(/[^a-z0-9]+/gi,"-")}-lap-${d.lap_number??"x"}.csv`;
    document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  function compareDuration(){
    if(!state.compareLapA||!state.compareLapB)return 1;
    return Math.max(
      Number(state.compareLapA.lapTimeSec)||0,
      Number(state.compareLapB.lapTimeSec)||0,
      1
    );
  }

  function setCompareProgress(progress){
    if(!state.compareLapA||!state.compareLapB)return;
    const p=Math.max(0,Math.min(1,Number(progress)||0));
    state.compareProgress=p;
    const t=AMSAnalysis.timeAt(state.compareLapA,p);
    if(Number.isFinite(t))state.compareReplayTime=t;
    compareTrack().setFocusedComparePosition(p);
    AMSCharts.setCompareExternalCursors(null,null);

    const duration=compareDuration();
    const seek=q("#compareReplaySeek");
    if(seek)seek.value=String(Math.round(Math.max(0,Math.min(1,state.compareReplayTime/duration))*1000));
    setText("compareReplayPosition",state.compareReplayTime.toFixed(1)+"s");
  }

  function setCompareReplayTime(timeSec){
    if(!state.compareLapA||!state.compareLapB)return null;
    const duration=compareDuration();
    const t=Math.max(0,Math.min(duration,Number(timeSec)||0));
    state.compareReplayTime=t;

    const result=compareTrack().setFocusedCompareReplayTime(t);
    if(result){
      state.compareProgress=result.pA;
      AMSCharts.setCompareExternalCursors(result.pA,result.pRef);
    }

    const seek=q("#compareReplaySeek");
    if(seek)seek.value=String(Math.round((t/duration)*1000));
    setText("compareReplayPosition",t.toFixed(1)+"s");
    return result;
  }

  function stopCompareReplay(){
    if(state.compareTimer)clearInterval(state.compareTimer);
    state.compareTimer=null;
    const b1=q("#compareReplayBtn"),b2=q("#compareReplayToggle");
    if(b1)b1.textContent="▶ Replay";
    if(b2)b2.textContent="▶";
  }

  async function startCompareReplay(){
    if(!state.compareLapA||!state.compareLapB)await compare();
    if(!state.compareLapA||!state.compareLapB)return;
    if(state.compareTimer){stopCompareReplay();return;}

    if(!(state.compareLapA.samples||[]).length||!(state.compareLapB.samples||[]).length)return;
    const duration=compareDuration();
    if(state.compareReplayTime>=duration-.001)state.compareReplayTime=0;

    const b1=q("#compareReplayBtn"),b2=q("#compareReplayToggle");
    if(b1)b1.textContent="■ Parar";
    if(b2)b2.textContent="■";

    // True delta replay: both laps share the same elapsed-time clock.
    // Each lap resolves its own track position p(t), so the faster lap moves
    // visibly ahead instead of being forced to the same LapDistPct.
    let previous=performance.now();
    state.compareTimer=setInterval(()=>{
      const now=performance.now();
      const dt=Math.max(0,Math.min(.25,(now-previous)/1000));
      previous=now;
      state.compareReplayTime=Math.min(duration,state.compareReplayTime+dt*state.compareSpeed);
      setCompareReplayTime(state.compareReplayTime);
      if(state.compareReplayTime>=duration)stopCompareReplay();
    },33);
  }

  function seekCompare(value){
    if(!state.compareLapA||!state.compareLapB)return;
    const ratio=Math.max(0,Math.min(1,Number(value)/1000));
    setCompareReplayTime(ratio*compareDuration());
  }

  async function compare(){
    const revision=accessRevision,run=++compareRevision,stale=()=>revision!==accessRevision||run!==compareRevision;
    stopCompareReplay();
    const chosen=state.compareOwnBests.find(l=>`best:${l.id}`===String(q("#compareLapA")?.value))||state.laps.find(l=>String(l.id)===String(q("#compareLapA")?.value));
    if(!chosen)return;
    await refreshCommunityReference(q("#compareLapB")?.value||null);
    if(stale())return;
    const aId=q("#compareLapA")?.value,bId=q("#compareLapB")?.value;
    const [a,b]=await Promise.all([detail(aId),detail(bId)]); if(!a||!b||stale())return;

    state.compareDetailA=a;state.compareDetailB=b;
    setText("compareTimeA",fmtLap(a.lap_time_ms)); setText("compareTimeB",fmtLap(b.lap_time_ms));
    const diff=Number(a.lap_time_ms)-Number(b.lap_time_ms);
    setText("compareDiff",Number.isFinite(diff)?((diff>=0?"+":"")+(diff/1000).toFixed(3)+"s"):"—");

    const compatible=a.simulator===b.simulator&&a.circuit===b.circuit&&a.car===b.car;
    setText("compareCompatibility",compatible?"MATCH":"DIFFERENT");
    setText("compareNote",compatible?"Mesma combinação · A laranja / referência azul":"Pista/carro/simulador diferentes");
    if(!compatible){
      state.compareLapA=null;state.compareLapB=null;
      document.dispatchEvent(new CustomEvent("ams-compare-data",{detail:{lapA:null,lapB:null}}));
      setText("compareFocusStatus","INCOMPATÍVEL");
      return;
    }

    const track=compareTrack();
    await track.load(a.circuit||"","",a.telemetry||[]);
    if(stale())return;
    state.compareLapA=AMSAnalysis.prepareLap(a);
    state.compareLapB=AMSAnalysis.prepareLap(b);
    state.compareProgress=0;
    state.compareReplayTime=0;

    AMSCharts.setZoom(0,1);
    AMSCharts.setCompare(state.compareLapA.samples,state.compareLapB.samples);
    track.renderFocusedCompare(state.compareLapA,state.compareLapB);
    setCompareReplayTime(0);
    document.dispatchEvent(new CustomEvent("ams-compare-data",{
      detail:{lapA:state.compareLapA,lapB:state.compareLapB,
        circuit:a.circuit||"",car:a.car||"",track}
    }));
  }

  function initWorkspace(){
    let saved={}; try{saved=JSON.parse(localStorage.getItem("ams_workspace")||"{}");}catch{}
    qa("[data-widget]").forEach(cb=>{
      if(saved[cb.dataset.widget]===false)cb.checked=false;
      const apply=()=>{const w=q('[data-workspace-widget="'+cb.dataset.widget+'"]');if(w)w.hidden=!cb.checked;saved[cb.dataset.widget]=cb.checked;localStorage.setItem("ams_workspace",JSON.stringify(saved));};
      cb.addEventListener("change",apply);apply();
    });
  }

  async function loadCloud(){
    const owner=AMSAuth.user?.id,revision=accessRevision;
    const current=()=>owner===AMSAuth.user?.id&&revision===accessRevision;
    if(!owner)return;
    const token=await AMSAuth.token(); if(!token)return;
    if(!current())return;
    try{
      const isCoach=await coachFlag(token);if(!current())return;
      const laps=await visibleLaps(token,isCoach);if(!current())return;
      const pilots=await visiblePilots(token,isCoach);
      if(!current())return;
      state.isCoach=isCoach;state.laps=laps;state.pilots=pilots;
      renderLaps();renderSessions();renderDriver();fillSelectors();
      await loadComparePersonalBests(token);
      if(!current())return;
      publishSetupSessions();
      await loadPublicRecords(token);
      if(!current())return;
      if(state.laps.length)await selectLap(state.laps[0].id);
      setText("connectionText",state.isCoach?"COACH · SUPABASE":"SUPABASE ACCOUNT");
    }catch(err){
      if(!current())return;
      console.warn("AMS portal data:",err); setText("connectionText","SUPABASE ERROR");
      const body=q("#lapsBody");if(body)body.innerHTML='<tr><td colspan="7" class="error-cloud">'+tl("Erro: ","Error: ")+escapeText(err.message||err)+'</td></tr>';
    }
  }

  document.addEventListener("ams-native-archive-ready",async()=>{
    if(AMSAuth.user?.id){document.dispatchEvent(new CustomEvent("ams-laps-changed"));return;}
    if(!window.AMSNativeArchive)return;
    const revision=accessRevision;
    try{const rows=await window.AMSNativeArchive();if(revision!==accessRevision)return;state.laps=rows;renderLaps();renderSessions();fillSelectors();publishSetupSessions();}
    catch(error){console.warn("Local archive:",error);}
  });
  document.addEventListener("ams-setup-request-sessions",publishSetupSessions);
  let lapRefreshQueue=Promise.resolve();
  const lapSignature=rows=>JSON.stringify((rows||[]).map(row=>[row.id,row.pilot_id,row.session_id,row.lap_number,row.lap_time_ms,row.completed_at,row.simulator,row.circuit,row.car,row.verified]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
  let cloudLapPolling=false;
  async function pollCloudLaps(){
    const owner=AMSAuth.user?.id,revision=accessRevision;
    if(!owner||cloudLapPolling||document.visibilityState==='hidden')return;
    cloudLapPolling=true;
    try{
      const token=await AMSAuth.token();if(!token)return;
      if(revision!==accessRevision||AMSAuth.user?.id!==owner)return;
      const rows=await visibleLaps(token,state.isCoach);
      if(revision!==accessRevision||AMSAuth.user?.id!==owner)return;
      if(lapSignature(rows)===lapSignature(state.laps))return;
      lapRefreshQueue=lapRefreshQueue.catch(()=>{}).then(()=>revision===accessRevision?refreshAllLapViews({phase:'cloud'},rows):null);
      await lapRefreshQueue;
    }catch(error){console.warn('AMS web lap refresh:',error);}
    finally{cloudLapPolling=false;}
  }
  window.AMSWebSync={refresh:pollCloudLaps};
  async function refreshAllLapViews(detail={},cloudRows=null){
    const owner=AMSAuth.user?.id,revision=accessRevision;
    const previousId=state.selectedId,previousRow=lapSignature(state.laps.filter(l=>l.id===previousId)),previousRef=q("#telemetryReferenceSelect")?.value||"";
    const token=AMSAuth.user?.id?await AMSAuth.token():null;
    if(owner!==AMSAuth.user?.id||revision!==accessRevision)return;
    if(AMSAuth.user?.id&&token){
      const rows=cloudRows||await visibleLaps(token,state.isCoach);
      if(owner!==AMSAuth.user?.id||revision!==accessRevision)return;
      state.laps=rows;
      state.pilots=await visiblePilots(token,state.isCoach);
      if(owner!==AMSAuth.user?.id||revision!==accessRevision)return;
    }else if(window.AMSNativeArchive){
      state.laps=await window.AMSNativeArchive();
    }
    state.cache.clear();
    renderLaps();renderSessions();renderDriver();fillSelectors();
    publishSetupSessions();
    if(token){
      await loadComparePersonalBests(token);
      await loadPublicRecords(token);
    }
    if(owner!==AMSAuth.user?.id||revision!==accessRevision)return;
    const changed=detail.lapId?state.laps.find(l=>l.local_lap_id===detail.lapId||l.id==="local:"+detail.lapId):null;
    const selected=changed||state.laps.find(l=>l.id===previousId)||state.laps[0];
    if(selected&&(selected.id!==previousId||!state.selectedDetail||lapSignature([selected])!==previousRow))await selectLap(selected.id);
    else if(selected&&(q("#telemetryReferenceSelect")?.value||"")!==previousRef)await refreshEngineeringAnalysis();
    document.dispatchEvent(new CustomEvent("ams-interface-laps-refreshed",{detail:{phase:detail.phase||"local",lapId:detail.lapId||null,count:state.laps.length,selectedId:selected?.id||null}}));
  }
  document.addEventListener("ams-laps-changed",e=>{
    const detail=e.detail||{};
    lapRefreshQueue=lapRefreshQueue.catch(()=>{}).then(()=>refreshAllLapViews(detail)).catch(err=>console.warn("AMS complete interface refresh:",err));
  });
  document.addEventListener("ams:languagechange",()=>{renderLaps();renderSessions();updateWorkspace();if(state.publicBoard)renderRecords();if(state.selectedDetail)setText("telemetryStatus",tl(`${(state.selectedDetail.telemetry||[]).length} amostras`,`${(state.selectedDetail.telemetry||[]).length} samples`));});
  q("#engineerAnalyzeBtn")?.addEventListener("click",analyzeEngineerSession);
  q("#engineerSessionSelect")?.addEventListener("change",()=>{
    engineerAnalysisRevision++;
    state.engineerReport=null;
    setText("engineerStatus","Pronto para analisar");
    const session=groupSessions(state.laps).find(s=>String(s.id)===String(q('#engineerSessionSelect')?.value));
    window.AMSEngineerReplay?.setLaps(session?.laps||[]);
  });
  q("#telemetryLapSelect")?.addEventListener("change",e=>selectLap(e.target.value));
  q("#telemetryReferenceSelect")?.addEventListener("change",()=>refreshEngineeringAnalysis());
  q("#miniSectorCount")?.addEventListener("change",e=>{state.miniCount=Math.max(5,Number(e.target.value)||20);refreshEngineeringAnalysis();});
  q("#zoomStart")?.addEventListener("input",e=>setZoomWindow(e.target.value,q("#zoomEnd")?.value||100));
  q("#zoomEnd")?.addEventListener("input",e=>setZoomWindow(q("#zoomStart")?.value||0,e.target.value));
  q("#zoomResetBtn")?.addEventListener("click",()=>setZoomWindow(0,100));
  q("#compareBtn")?.addEventListener("click",compare);
  q("#compareLapA")?.addEventListener("change",()=>void refreshCommunityReference());
  q("#compareReplayBtn")?.addEventListener("click",startCompareReplay);
  q("#compareReplayToggle")?.addEventListener("click",startCompareReplay);
  q("#compareReplaySeek")?.addEventListener("input",e=>seekCompare(e.target.value));
  q("#compareReplaySpeed")?.addEventListener("change",e=>{state.compareSpeed=Math.max(.25,Number(e.target.value)||1);});
  q("#compareFocusZoom")?.addEventListener("change",e=>compareTrack().setFocusedCompareZoom(e.target.value));
  q("#exportCsvBtn")?.addEventListener("click",exportTelemetryCsv);
  document.addEventListener("ams-trajectory-seek",e=>{
    const p=Math.max(0,Math.min(1,Number(e.detail?.progress)||0));
    renderAnalysisCursor(p);
    AMSCharts.setExternalCursor(p);
    switchView("telemetry");
  });
  AMSCharts.setCompareCursorCallback(p=>{
    if(p===null||!state.compareLapA)return;
    if(state.compareTimer)stopCompareReplay();
    setCompareProgress(Math.max(0,Math.min(1,Number(p)||0)));
  });
  AMSCharts.setCursorCallback(p=>renderAnalysisCursor(p));

  window.addEventListener("resize",()=>{AMSCharts.drawAll();AMSTrack.setPosition(AMSTrack.progress);});
  function clearHistoricalAccess(){
    accessRevision++;selectionRevision++;engineerAnalysisRevision++;compareRevision++;
    if(window.AMSCharts)AMSCharts.liveSamples=[];
    stopCompareReplay();window.AMSEngineerReplay?.setLaps([]);if(window.AMSCompareTrack)AMSCompareTrack.focusedCompare=null;if(window.AMSTrack)AMSTrack.trajectoryCompare=null;
    state.laps=[];state.pilots=[];state.cache.clear();state.selectedId=null;state.selectedDetail=null;
    state.analysisLap=null;state.analysisRef=null;state.analysisResult=null;state.engineerReport=null;
    state.compareLapA=null;state.compareLapB=null;state.compareDetailA=null;state.compareDetailB=null;state.compareBest=null;state.compareOwnBests=[];
    AMSCharts.setTelemetry([]);AMSCharts.setReference([]);AMSCharts.setCompare([],[]);
    AMSEngineer.render({ok:false,reason:window.AMSi18n?.getLanguage?.()==='en'?"Select a session to analyse.":"Seleciona uma sessão para analisar."});
    for(const id of ['engineerTrackSvg','compareFocusSvg','compareMiniMapSvg'])q('#'+id)?.replaceChildren();
    for(const id of ['compareTimeA','compareTimeB','compareDiff','workspaceTrack','workspaceTiming','workspaceTelemetry','telemetryStatus'])setText(id,"—");
    updateTelemetrySummary(null);
    for(const id of ['sectorAnalysisBody','miniSectorBody','drivingEventsBody'])q('#'+id)?.replaceChildren();
    renderLaps();renderSessions();renderDriver();fillSelectors();publishSetupSessions();
    document.dispatchEvent(new CustomEvent("ams-compare-data",{detail:{lapA:null,lapB:null}}));
    document.dispatchEvent(new CustomEvent("ams-3d-telemetry-data",{detail:{lap:null,ref:null}}));
    document.dispatchEvent(new CustomEvent("ams-setup-engineer-evidence",{detail:{sessionId:null,report:null}}));
  }
  document.addEventListener("ams-team-access-changed",()=>{
    clearHistoricalAccess();if(AMSAuth.user?.id)void loadCloud();
  });
  document.addEventListener("ams-team-open-lap",event=>{
    if(state.laps.some(l=>String(l.id)===String(event.detail?.id)))void selectLap(event.detail.id,true);
  });
  document.addEventListener("ams-auth-changed",e=>{
    clearHistoricalAccess();state.isCoach=false;
    if(e.detail?.user)void loadCloud();
  });

  initWorkspace();
  AMSAuth.init();
  setInterval(()=>void pollCloudLaps(),Math.max(2500,Number(AMS_CONFIG.lapPollMs)||5000));
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void pollCloudLaps();});
  AMSRealtime.start();
})();
