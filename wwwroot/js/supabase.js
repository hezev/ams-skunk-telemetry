window.AMSSupabase = {
  get url(){ return AMS_CONFIG.supabaseUrl; },
  get anonKey(){ return AMS_CONFIG.publishableKey; },

  headers(token){
    const h = { apikey:this.anonKey, Accept:"application/json" };
    if(token) h.Authorization = "Bearer " + token;
    return h;
  },

  async request(path,{token,method="GET",body}={}){
    const headers=this.headers(token);
    if(body!==undefined) headers["Content-Type"]="application/json";
    const res=await fetch(this.url+path,{
      method,headers,
      body:body===undefined?undefined:JSON.stringify(body),
      cache:"no-store"
    });
    if(!res.ok){
      const data=await res.json().catch(()=>({}));
      throw new Error(data.message||data.msg||data.error_description||data.error||("HTTP "+res.status));
    }
    if(res.status===204) return null;
    const text=await res.text();
    return text?JSON.parse(text):null;
  },

  async getLiveSessions(token,pilotId=null){
    const params={
      select:"pilot_id,simulator,circuit,car,sample,drivers,updated_at",
      order:"updated_at.desc",
      limit:"100"
    };
    if(pilotId) params.pilot_id="eq."+pilotId;
    return this.request("/rest/v1/ams_live_sessions?"+new URLSearchParams(params),{token});
  },

  async getLaps(token,pilotId=null){
    const params={
      select:"id,pilot_id,local_lap_id,simulator,circuit,car,lap_time_ms,completed_at,lap_number,session_id,verified",
      order:"completed_at.desc",
      limit:"250"
    };
    if(pilotId) params.pilot_id="eq."+pilotId;
    return this.request("/rest/v1/ams_laps?"+new URLSearchParams(params),{token});
  },

  async getBestLaps(token,pilotId=null,shared=false){
    const params={
      select:"id,pilot_id,simulator,circuit,circuit_layout,car,lap_time_ms,completed_at,verified",
      order:"lap_time_ms.asc",
      limit:"150"
    };
    if(pilotId) params.pilot_id="eq."+pilotId;
    if(shared) params.shared="eq.true";
    return this.request("/rest/v1/ams_best_laps?"+new URLSearchParams(params),{token});
  },

  async getLapTelemetry(token,id){
    // "*" rather than a column list: telemetry_path (ADR-U083) only exists on migrated rows.
    const q=new URLSearchParams({select:"*",id:"eq."+id,limit:"1"});
    const rows=await this.request("/rest/v1/ams_laps?"+q,{token});
    return this.hydrateLap(rows?.[0]||null,token);
  },
  // R115: same decoding path for ams_laps, ams_best_laps and the coach RPC (inline rows, ams-columns-v1, Storage).
  async hydrateLap(row,token){
    if(!row)return null;
    return this.restoreLapAliases(await this.loadStoredTelemetry(row,token));
  },

  // ADR-U083 (10/12/2026): laps from newer clients keep their telemetry in Storage (gzip of the ams-columns-v1 JSON).
  // The row carries telemetry_path; the coach RPC returns {"format":"ams-storage-v1","path":…} in "telemetry".
  lapBucket:"ams-lap-telemetry",
  storedTelemetryPath(row){
    const t=row?.telemetry;
    if(Array.isArray(t)||(t&&typeof t==="object"&&t.format!=="ams-storage-v1"))return null; // inline telemetry
    const path=row?.telemetry_path??(t&&typeof t==="object"?t.path:null);
    if(path==null)return null;
    if(typeof path!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9._-]{25,100}\.json\.gz$/.test(path))
      throw new Error("Telemetria da cloud com caminho inválido.");
    return path;
  },
  async loadStoredTelemetry(row,token,{signal}={}){
    const path=this.storedTelemetryPath(row);
    if(!path)return row;
    const headers={apikey:this.anonKey};if(token)headers.Authorization="Bearer "+token;
    const res=await fetch(this.url+"/storage/v1/object/authenticated/"+this.lapBucket+"/"+path,{headers,signal,cache:"no-store"});
    if(!res.ok)throw new Error("Telemetria da cloud indisponível (HTTP "+res.status+").");
    const bytes=new Uint8Array(await res.arrayBuffer());
    // Stored as application/gzip; if something on the way already decoded it (Content-Encoding), it is plain JSON.
    const gzip=bytes.length>1&&bytes[0]===0x1f&&bytes[1]===0x8b;
    if(!gzip&&bytes.length>this.maxStoredTelemetryBytes)throw new Error(this.storedTooLarge);
    const text=gzip?await this.gunzipBounded(bytes,this.maxStoredTelemetryBytes,signal):new TextDecoder().decode(bytes);
    row.telemetry=JSON.parse(text);
    return row;
  },
  // Review 10/12/2026: the server never reads these files, so a teammate could store a small gzip that expands
  // to gigabytes (strategy autofill reads team laps unprompted). Real laps are ~0.2-17 MB of JSON.
  maxStoredTelemetryBytes:64*1024*1024,
  storedTooLarge:"Telemetria da cloud demasiado grande depois de descomprimida.",
  async gunzipBounded(bytes,limit,signal){
    const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const chunks=[];let total=0;
    try{
      for(;;){
        if(signal?.aborted)throw signal.reason??new DOMException("Aborted","AbortError");
        const {done,value}=await reader.read();
        if(done)break;
        total+=value.byteLength;
        if(total>limit)throw new Error(this.storedTooLarge);
        chunks.push(value);
      }
    }catch(error){reader.cancel().catch(()=>{});throw error;}
    const out=new Uint8Array(total);let offset=0;
    for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.byteLength;}
    return new TextDecoder().decode(out);
  },

  // Archive schema 5 (R104) stores each channel once. Older readers used legacy aliases, so they are
  // restored here as non-enumerable views of the same value: CSV export and channel counts stay de-duplicated.
  lapAliases:[["position","trackPositionPct"],["lap","lapNumber"],["lastLap","lastLapTime"],["bestLap","bestLapTime"],
    ["classPosition","positionClass"],["latG","gLat"],["longG","gLong"],
    ["tempFL","tyreFL"],["tempFR","tyreFR"],["tempRL","tyreRL"],["tempRR","tyreRR"],
    ["pressFL","tyrePressureFL"],["pressFR","tyrePressureFR"],["pressRL","tyrePressureRL"],["pressRR","tyrePressureRR"]],
  // R107 (03/12/2026): cloud laps are stored channel by channel ("ams-columns-v1", see desktop/TelemetryColumns.cs).
  // Expanded here back to one object per sample, exactly as captured: missing keys stay missing and float32
  // columns ("f32") are restored with Math.fround. Row-format laps (older uploads, local archive) pass through.
  decodeTelemetry(t){
    if(Array.isArray(t)||!t||typeof t!=="object"||t.format!=="ams-columns-v1")return t;
    const n=Number(t.length),keys=t.keys,columns=t.columns;
    if(!Number.isInteger(n)||n<0||n>500000||!Array.isArray(keys)||!columns||typeof columns!=="object")throw new Error("Telemetria da cloud em formato inválido.");
    const out=Array.from({length:n},()=>({}));
    for(const key of keys){
      if(typeof key!=="string"||key==="__proto__")throw new Error("Telemetria da cloud em formato inválido.");
      const c=Object.hasOwn(columns,key)?columns[key]:null;if(!c||typeof c!=="object")throw new Error("Telemetria da cloud em formato inválido.");
      const f=c.f32===true?v=>typeof v==="number"?Math.fround(v):v:v=>v;
      if(Array.isArray(c.runs)){
        let i=0;
        for(let r=0;r<c.runs.length;r+=2){const v=f(c.runs[r]),count=c.runs[r+1];if(!Number.isInteger(count)||count<1||i+count>n)throw new Error("Telemetria da cloud em formato inválido.");for(let k=0;k<count;k++)out[i++][key]=v;}
        if(i!==n)throw new Error("Telemetria da cloud em formato inválido.");
      }else{
        const values=c.values,at=c.at;
        if(!Array.isArray(values)||(at!==undefined&&(!Array.isArray(at)||at.length!==values.length))||(at===undefined&&values.length!==n))throw new Error("Telemetria da cloud em formato inválido.");
        for(let j=0;j<values.length;j++){const i=at?at[j]:j;if(!Number.isInteger(i)||i<0||i>=n)throw new Error("Telemetria da cloud em formato inválido.");out[i][key]=f(values[j]);}
      }
    }
    return out;
  },
  restoreLapAliases(row){
    if(row&&row.telemetry&&!Array.isArray(row.telemetry))row.telemetry=this.decodeTelemetry(row.telemetry);
    const samples=Array.isArray(row?.telemetry)?row.telemetry:null;
    if(!samples)return row;
    for(const s of samples){
      if(!s||typeof s!=="object")continue;
      for(const [alias,canonical] of this.lapAliases)
        if(!(alias in s)&&canonical in s)Object.defineProperty(s,alias,{value:s[canonical],enumerable:false,configurable:true,writable:true});
    }
    return row;
  },

  fresh(row){
    return Boolean(row?.updated_at && Date.now()-Date.parse(row.updated_at)<=AMS_CONFIG.liveFreshnessMs);
  },

  samplePosition(sample){
    if(!sample || typeof sample!=="object") return null;

    // Collector samples store track position as 0..100 percent (position = LapDistPct*100); _p is 0..1 progress.
    const percentKeys=["trackPositionPct","track_position_pct","position"];
    for(const k of percentKeys){
      const v=sample[k]===null||sample[k]===""?NaN:Number(sample[k]);
      if(Number.isFinite(v)) return Math.max(0,Math.min(1,v/100));
    }
    const progress=sample._p===null||sample._p===""?NaN:Number(sample._p);
    if(Number.isFinite(progress)) return Math.max(0,Math.min(1,progress));

    // Native/normalized variants may already be 0..1.
    const normalizedKeys=["LapDistPct","lapDistPct","lap_dist_pct","trackPosition","track_position","lapPct","lap_pct"];
    for(const k of normalizedKeys){
      const v=Number(sample[k]);
      if(Number.isFinite(v)){
        if(v>1 && v<=100) return v/100;
        return Math.max(0,Math.min(1,v));
      }
    }
    return null;
  }
};
