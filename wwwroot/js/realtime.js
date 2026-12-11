window.AMSRealtime = {
  tr(pt,en){return window.AMSi18n?.getLanguage?.()==="en"?en:pt;},
  liveDirty:true,
  chartSig:"",
  mode:"offline",
  liveRows:[],
  polling:false,
  nextCloudPoll:0,
  liveCloudAvailable:true,
  fuelPerLap:null,

  set(id,value){
    const e=document.getElementById(id);
    if(e) e.textContent=value;
  },

  applySample(row){
    const p=row?.sample||{};
    const num=(...keys)=>{
      for(const k of keys){
        const v=Number(p[k]);
        if(Number.isFinite(v)) return v;
      }
      return null;
    };

    const speed=num("speed","speedKph","speed_kph");
    const rpm=num("rpm");
    const gear=num("gear");
    const delta=num("delta","lapDelta","lap_delta");
    const fuel=num("fuel","fuelLitres","fuel_l");
    const throttle=num("throttle");
    const brake=num("brake");
    const steer=num("steer","steering","steeringAngle","steering_angle");
    const latG=num("latG","lat_g","lateralG","lateral_g");
    const longG=num("longG","long_g","longitudinalG","longitudinal_g");
    const trackPos=AMSSupabase.samplePosition(p);
    const bestLap=num("bestLap","best_lap","bestLapTime","best_lap_time");
    const lastLap=num("lastLap","last_lap","lastLapTime","last_lap_time");
    const position=num("positionOverall","overallPosition","overall_position");
    const classPosition=num("positionClass","classPosition","class_position");

    const lapText=v=>{
      if(v===null) return null;
      if(v>10000){
        const m=Math.floor(v/60000);
        return m+":"+((v-m*60000)/1000).toFixed(3).padStart(6,"0");
      }
      if(v>60){
        const m=Math.floor(v/60);
        return m+":"+(v-m*60).toFixed(3).padStart(6,"0");
      }
      return v.toFixed(3);
    };

    if(bestLap!==null) this.set("bestLap",lapText(bestLap));
    if(lastLap!==null) this.set("lastLap",lapText(lastLap));
    if(position!==null) this.set("position","P"+Math.round(position));
    if(classPosition!==null) this.set("classPosition","P"+Math.round(classPosition));
    if(speed!==null) this.set("speed",Math.round(speed));
    if(rpm!==null) this.set("rpm",Math.round(rpm));
    if(gear!==null) this.set("gear",Math.round(gear));
    if(delta!==null) this.set("delta",(delta>=0?"+":"")+delta.toFixed(3));
    if(fuel!==null){
      this.set("fuel",fuel.toFixed(1)+" L");
      const fpl=Number(this.fuelPerLap);
      this.set("fuelLaps",Number.isFinite(fpl)&&fpl>0?(fuel/fpl).toFixed(1):"—");
    }
    if(throttle!==null){ this.set("throttlePct",Math.round(throttle)+"%"); const e=document.getElementById("throttleBar"); if(e)e.style.width=Math.max(0,Math.min(100,throttle))+"%"; }
    if(brake!==null){ this.set("brakePct",Math.round(brake)+"%"); const e=document.getElementById("brakeBar"); if(e)e.style.width=Math.max(0,Math.min(100,brake))+"%"; }
    if(steer!==null){ this.set("steerDeg",(steer>=0?"+":"")+steer.toFixed(0)+"°"); const e=document.getElementById("steerBar"); if(e)e.style.width=Math.max(0,Math.min(100,50+steer*2))+"%"; }
    if(latG!==null) this.set("latG",(latG>=0?"+":"")+latG.toFixed(2));
    if(longG!==null) this.set("longG",(longG>=0?"+":"")+longG.toFixed(2));
    for(const [id,key] of [["tireFL","tyreFL"],["tireFR","tyreFR"],["tireRL","tyreRL"],["tireRR","tyreRR"]]){
      const v=Number(p[key]); if(Number.isFinite(v)) this.set(id,v.toFixed(1)+"°");
    }
    const session=Number(p.sessionTime); if(Number.isFinite(session)) this.set("sessionTime",session.toFixed(1)+"s");
    const flag=p.flagText; if(flag) this.set("liveFlag",String(flag));
    if(row?.circuit) this.set("liveTrack",row.circuit);
    if(row?.circuit)this.set('trackChip',row.circuit);
    if(this.mode==='native'||this.mode==='cloud'){
      this.set('liveBadgeText','LIVE');this.set('lapStateChip','LIVE');
      if(session>=0&&Number.isFinite(session))this.set('liveRaceTime',session.toFixed(1)+'s');
    }

    const d=document.getElementById("delta");
    if(d && delta!==null){
      d.classList.toggle("green",delta<=0);
      d.classList.toggle("red",delta>0);
    }

    window.AMSCharts?.pushLiveSample?.(p);this.liveDirty=true;

    if(row?.circuit && document.getElementById("trackName")?.textContent!==row.circuit){
      this.set("trackName",row.circuit);
    }
    if(row?.car) this.set("carName",row.car);
    if(row?.simulator) this.set("simName",row.simulator);
  },

  html(v){
    return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  },

  renderCloudTiming(rows){
    const body=document.getElementById("timingBody");
    if(!body || !Array.isArray(rows)) return;
    if(!rows.length){body.replaceChildren();this.set('liveCars','—');return;}
    this.set('liveCars',String(rows.length));

    const get=(p,...keys)=>{
      for(const k of keys){
        const v=p?.[k];
        if(v!==undefined && v!==null && v!=="") return v;
      }
      return null;
    };

    const lapText=v=>{
      const n=Number(v);
      if(!Number.isFinite(n)) return v ?? "—";
      if(n>10000){
        const m=Math.floor(n/60000);
        return m+":"+((n-m*60000)/1000).toFixed(3).padStart(6,"0");
      }
      if(n>60){
        const m=Math.floor(n/60);
        return m+":"+(n-m*60).toFixed(3).padStart(6,"0");
      }
      return n.toFixed(3);
    };

    const mapped=rows.map((row,i)=>{
      const p=row.sample||{};
      return {
        row,p,
        pos:Number(String(row.pilot_id).includes(":car:")?get(p,"position","positionOverall"):get(p,"positionOverall","overallPosition","overall_position")) || i+1,
        cls:Number(get(p,"positionClass","classPosition","class_position")) || null,
        name:get(p,"driverName","driver_name","name") || (row.pilot_id===AMSAuth.user?.id?this.tr("Tu","You"):this.tr("Piloto AMS","AMS Driver")),
        number:get(p,"carNumber","car_number","number") || "",
        lap:get(p,"lap","lapNumber","lap_number") ?? "—",
        last:get(p,"lastLap","last_lap","lastLapTime","last_lap_time"),
        best:get(p,"bestLap","best_lap","bestLapTime","best_lap_time"),
        delta:get(p,"delta","lapDelta","lap_delta"),
        gap:get(p,"gap","gapToLeader","gap_to_leader"),
        fuel:get(p,"fuel","fuelLitres","fuel_l"),
        stint:get(p,"stint","stintLap","stint_lap")
      };
    }).sort((a,b)=>a.pos-b.pos);

    body.innerHTML="";
    for(const d of mapped){
      const tr=document.createElement("tr");
      if(d.row.pilot_id===AMSAuth.user?.id) tr.classList.add("focus-row");
      const deltaNum=Number(d.delta);
      const deltaText=d.delta===null||d.delta===undefined?"—":(Number.isFinite(deltaNum)?((deltaNum>=0?"+":"")+deltaNum.toFixed(3)):String(d.delta));
      tr.innerHTML=`<td><strong>${this.html(d.pos)}</strong></td><td>${this.html(d.cls?"P"+d.cls:"—")}</td><td><strong>${this.html(d.name)}</strong><br><small>${this.html(d.number?("#"+String(d.number).replace("#","")):"")}</small></td><td>${this.html(d.row.car||"—")}</td><td>${this.html(d.lap)}</td><td>${this.html(d.last!=null?lapText(d.last):"—")}</td><td>${this.html(d.best!=null?lapText(d.best):"—")}</td><td class="${Number.isFinite(deltaNum)?(deltaNum<=0?"green":"red"):""}">${this.html(deltaText)}</td><td>${this.html(d.gap??"—")}</td><td>${this.html(d.fuel!=null?Number(d.fuel).toFixed(1)+" L":"—")}</td><td>${this.html(d.stint??"—")}</td>`;
      body.appendChild(tr);
    }
  },

  clearRealData(message="SEM LIVE CLOUD"){
    const ids=["bestLap","lastLap","position","classPosition","speed","rpm","gear","delta","fuel","fuelLaps","throttlePct","brakePct","steerDeg","latG","longG","tireFL","tireFR","tireRL","tireRR"];
    ids.forEach(id=>this.set(id,"—"));
    for(const id of ["throttleBar","brakeBar","steerBar"]){
      const e=document.getElementById(id);
      if(e)e.style.width="0%";
    }
    for(const id of ["liveRaceTime","sessionTime","liveFlag","liveTrack","trackName","carName","simName"])this.set(id,"—");
    this.set("liveBadgeText","OFFLINE");this.set("lapStateChip","SEM LIVE");this.set("trackChip","SEM DADOS LIVE");
    if(window.AMSCharts)AMSCharts.liveSamples=[];this.liveDirty=true;
    const c=document.getElementById("connectionText");
    if(c)c.textContent=message;
  },

  async pollCloud(){
    if(window.AMSNativeLiveUntil>Date.now())return;
    if(this.polling || !AMSAuth.user?.id || !this.liveCloudAvailable) return;
    this.polling=true;
    const owner=AMSAuth.user.id;
    try{
      const token=await AMSAuth.token();
      if(!token||owner!==AMSAuth.user?.id) return;

      const rows=await AMSSupabase.getLiveSessions(token,owner);
      if(window.AMSNativeLiveUntil>Date.now()||owner!==AMSAuth.user?.id)return;
      const fresh=(rows||[]).filter(r=>AMSSupabase.fresh(r));

      if(fresh.length){
        this.mode="cloud";
        // Driver grid published from a simulator is embedded in a single owner's
        // live row. Expand for presentation ONLY, not for authentication/ownership.
        const expanded=fresh.flatMap(row=>{
          const ownIndex=Number(row?.sample?.carIdx);
          const others=(Array.isArray(row.drivers)?row.drivers:[])
            .filter(d=>d && (Number.isFinite(Number(d.lapFraction))||Number.isFinite(Number(d.trackPositionPct))))
            .filter(d=>!Number.isFinite(ownIndex)||Number(d.carIdx)!==ownIndex)
            .map(d=>({
              pilot_id:String(row.pilot_id)+":car:"+String(d.carIdx),
              simulator:row.simulator,circuit:row.circuit,
              car:d.carName||row.car,sample:d,updated_at:row.updated_at
            }));
          return [row,...others];
        });
        this.liveRows=expanded;
        const own=fresh.find(r=>r.pilot_id===AMSAuth.user.id)||fresh[0];
        this.applySample(own);
        this.renderCloudTiming(expanded);
        document.dispatchEvent(new CustomEvent("ams-live-update",{detail:{rows:expanded}}));

        const c=document.getElementById("connectionText");
        if(c) c.textContent=this.tr("SUPABASE EM DIRETO","SUPABASE LIVE");

        const top=document.querySelector(".live-badge");
        if(top) top.title=this.tr("Dados em direto AMS Telemetry","Live AMS Telemetry data");
      }else{
        this.mode="offline";
        this.liveRows=[];
        this.renderCloudTiming([]);
        this.clearRealData(this.tr("SEM DADOS EM DIRETO","NO LIVE DATA"));
        document.dispatchEvent(new CustomEvent("ams-live-update",{detail:{rows:[]}}));
      }
    }catch(err){
      if(owner!==AMSAuth.user?.id)return;
      this.mode="offline";
      this.liveRows=[];
      this.renderCloudTiming([]);
      const msg=String(err?.message||err||"Erro Supabase");
      if(msg.includes("ams_live_sessions") && /not find|does not exist|relation/i.test(msg)){
        this.liveCloudAvailable=false;
        this.clearRealData(this.tr("LIVE CLOUD NÃO CONFIGURADO","LIVE CLOUD NOT CONFIGURED"));
      }else{
        this.clearRealData("CLOUD: "+msg.slice(0,48));
      }
      const c=document.getElementById("connectionText");
      if(c)c.title=msg;
      document.dispatchEvent(new CustomEvent("ams-live-update",{detail:{rows:[]}}));
      console.warn("AMS Supabase live:",err);
    }finally{
      this.polling=false;
    }
  },

  start(){
    setInterval(()=>{
      const now=Date.now();
      if(now>=this.nextCloudPoll){
        this.nextCloudPoll=now+AMS_CONFIG.livePollMs;
        this.pollCloud();
      }

      const sig=[...document.querySelectorAll("canvas.trace,#dashboardChart")].map(c=>c.clientWidth+"x"+c.clientHeight).join(",");
      if(this.liveDirty||sig!==this.chartSig){this.liveDirty=false;this.chartSig=sig;AMSCharts.drawAll();}
    },250);
  }
};
document.addEventListener('ams-auth-changed',event=>{
  if(event.detail?.user)return;
  AMSRealtime.mode='offline';AMSRealtime.liveRows=[];
  AMSRealtime.clearRealData(AMSRealtime.tr('SEM SESSÃO','SIGNED OUT'));
  AMSRealtime.renderCloudTiming([]);
  document.dispatchEvent(new CustomEvent('ams-live-update',{detail:{rows:[]}}));
});
