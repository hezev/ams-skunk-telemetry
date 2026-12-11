/* R112 · Polimento visual (ADR-U087): estados vazios, barra de topo, troca de voltas,
   rótulos/eixo partilhado/minissetores nos gráficos, ajuste do mapa e conversa do rádio.
   Só lê o DOM e estados públicos; não altera dados nem fluxos. */
(()=>{
'use strict';
const $=id=>document.getElementById(id);
// Textos novos em PT/EN/FR/ES (AMSi18n.pair só conhece PT/EN).
const tr4=(pt,en,fr,es)=>({pt,en,fr,es})[window.AMSi18n?.getLanguage?.()||'pt']??pt;
const debounce=(fn,ms)=>{let t=0;return()=>{clearTimeout(t);t=setTimeout(fn,ms);};};
const goView=v=>document.querySelector('nav [data-view="'+v+'"],[data-view="'+v+'"]')?.click();

/* 1 · Estados vazios */
function emptyState(view){
  const el=document.createElement('div');el.className='ams-empty-state';el.setAttribute('role','status');
  const fill=()=>{el.innerHTML='<div class="ams-empty-icon" aria-hidden="true">◌</div>'+
    '<h2>'+tr4('Sem sessão em direto','No live session','Aucune session en direct','Sin sesión en directo')+'</h2>'+
    '<p>'+tr4('Quando tu ou um colega de equipa estiverem em pista com o AMS Telemetry ligado, a sessão aparece aqui automaticamente.','When you or a team-mate are on track with AMS Telemetry running, the session appears here automatically.','Quand toi ou un coéquipier êtes en piste avec AMS Telemetry, la session apparaît ici automatiquement.','Cuando tú o un compañero estéis en pista con AMS Telemetry, la sesión aparece aquí automáticamente.')+'</p>'+
    '<ol class="ams-empty-steps"><li><b>1</b>'+tr4('Abrir o AMS Telemetry no PC','Open AMS Telemetry on the PC','Ouvrir AMS Telemetry sur le PC','Abrir AMS Telemetry en el PC')+'</li><li><b>2</b>'+tr4('Entrar em pista','Get on track','Prendre la piste','Salir a pista')+'</li><li><b>3</b>'+tr4('Conduzir uma volta','Drive a lap','Faire un tour','Dar una vuelta')+'</li></ol>'+
    '<div class="ams-empty-actions">'+
    '<button type="button" class="ams-btn ams-btn-primary" data-go="telemetry">'+tr4('Ver voltas gravadas','View recorded laps','Voir les tours enregistrés','Ver vueltas grabadas')+'</button>'+
    '<button type="button" class="ams-btn" data-go="compare">'+tr4('Comparar voltas','Compare laps','Comparer des tours','Comparar vueltas')+'</button>'+
    '<button type="button" class="ams-btn" data-dismiss>'+tr4('Mostrar painel mesmo assim','Show dashboard anyway','Afficher le tableau de bord quand même','Mostrar el panel de todos modos')+'</button></div>';};
  fill();document.addEventListener('ams:languagechange',fill);
  el.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.dataset.go)goView(b.dataset.go);
    if(b.hasAttribute('data-dismiss')){document.body.classList.add('ams-empty-dismissed');const h=view.querySelector('h1');if(h){h.tabIndex=-1;h.focus({preventScroll:true});}}
  });
  const title=view.querySelector(':scope>.titlebar');
  if(title)title.after(el);else view.prepend(el);
}
for(const id of ['dashboard','live']){const v=$(id);if(v)emptyState(v);}

/* 3 · Estado na barra de topo */
function syncStatus(){
  const mode=window.AMSRealtime?.mode,text=($('liveBadgeText')?.textContent||'').trim().toUpperCase();
  const online=(mode==='native'||mode==='cloud')||(mode==null&&text==='LIVE');
  const was=!document.body.classList.contains('ams-sim-offline');
  document.body.classList.toggle('ams-sim-offline',!online);
  if(online&&!was)document.body.classList.remove('ams-empty-dismissed');
  $('liveBadge')?.classList.toggle('ams-online',online);
  for(const id of ['simName','trackName','carName']){
    const el=$(id);if(el)el.classList.toggle('ams-empty',!el.textContent.trim()||/^[—–-]+$/.test(el.textContent.trim()));
  }
}
document.addEventListener('ams-live-update',()=>requestAnimationFrame(syncStatus));
const badgeText=$('liveBadgeText');if(badgeText)new MutationObserver(syncStatus).observe(badgeText,{childList:true,characterData:true,subtree:true});
const strip=document.querySelector('header.topbar .session-strip');if(strip)new MutationObserver(debounce(syncStatus,50)).observe(strip,{childList:true,characterData:true,subtree:true});
setInterval(syncStatus,1500);syncStatus();

/* 3 · ⇄ Trocar Volta A / Referência (Telemetria) */
(()=>{
  const a=$('telemetryLapSelect'),r=$('telemetryReferenceSelect');
  const host=r?.closest('label');if(!a||!r||!host)return;
  const b=document.createElement('button');b.type='button';b.id='amsLapSwap';b.className='ams-btn';b.textContent='⇄';
  const label=()=>tr4('Trocar Volta A e Referência','Swap Lap A and Reference','Échanger Tour A et Référence','Intercambiar Vuelta A y Referencia');
  b.title=label();b.setAttribute('aria-label',label());
  host.after(b);
  const has=(sel,v)=>[...sel.options].some(o=>o.value===v);
  let busy=false;
  const refresh=()=>{b.disabled=busy||!(a.value&&r.value&&has(a,r.value));};
  b.addEventListener('click',async()=>{
    const oldA=a.value,oldR=r.value;if(busy||!oldA||!oldR||!has(a,oldR))return;
    busy=true;b.disabled=true;
    try{
      a.value=oldR;a.dispatchEvent(new Event('change',{bubbles:true}));
      // selectLap é assíncrono e reconstrói a lista de referências: esperar que a antiga Volta A apareça.
      const t0=performance.now();
      while(performance.now()-t0<8000&&!(a.value===oldR&&has(r,oldA)&&r.options.length>1))await new Promise(res=>setTimeout(res,80));
      // fillReferenceSelector escolhe a mais rápida; só se mudar a referência quando não for já a antiga Volta A.
      if(a.value===oldR&&has(r,oldA)&&r.value!==oldA){r.value=oldA;r.dispatchEvent(new Event('change',{bubbles:true}));}
    }finally{busy=false;refresh();}
  });
  a.addEventListener('change',refresh);r.addEventListener('change',refresh);
  new MutationObserver(refresh).observe(r,{childList:true});new MutationObserver(refresh).observe(a,{childList:true});
  document.addEventListener('ams:languagechange',()=>{b.title=label();b.setAttribute('aria-label',label());});
  refresh();
})();

/* 2 · Gráficos: unidades, eixo X partilhado e faixa de minissetores */
const tele=$('telemetry'),grid=tele?.querySelector('.telemetry-grid');
if(grid){
  const cards=()=>[...grid.querySelectorAll(':scope>.card.ams-vertical-chart, :scope>.card')].filter(c=>c.querySelector('canvas.trace'));
  const units=()=>{
    const specs=window.AMSCharts?.specs||{};
    for(const c of cards()){
      const cv=c.querySelector('canvas.trace'),head=c.querySelector('.card-title');
      const u=specs[cv?.dataset.trace]?.unit;
      if(head&&u&&head.dataset.amsUnit!==String(u))head.dataset.amsUnit=String(u);
    }
  };
  const sharedAxis=()=>{
    const wide=matchMedia('(min-width:1100px)').matches;
    const visible=cards().filter(c=>c.offsetParent&&!c.classList.contains('ams-channel-empty'));
    const last=visible[visible.length-1];let changed=false;
    for(const c of cards()){
      const cv=c.querySelector('canvas.trace');if(!cv)continue;
      const want=wide&&visible.includes(c)&&c!==last&&!c.classList.contains('ams-chart-expanded')?'1':'';
      if((cv.dataset.amsCompactX||'')!==want){if(want)cv.dataset.amsCompactX=want;else delete cv.dataset.amsCompactX;changed=true;}
    }
    if(changed)window.AMSCharts?.scheduleDraw?.();
  };
  const emptyText=()=>{const t=tr4('Sem dados nesta volta','No data on this lap','Aucune donnée sur ce tour','Sin datos en esta vuelta');for(const c of cards())if(c.dataset.amsEmptyText!==t)c.dataset.amsEmptyText=t;};
  const sync=debounce(()=>{units();emptyText();sharedAxis();},60);
  new MutationObserver(sync).observe(grid,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style','hidden']});
  new MutationObserver(sync).observe(tele,{attributes:true,attributeFilter:['class']});
  document.addEventListener('ams:languagechange',sync);
  addEventListener('resize',sync);
  setTimeout(sync,300);

  // faixa de minissetores
  const body=$('miniSectorBody');
  const bar=document.createElement('div');bar.className='ams-ms-strip';
  bar.innerHTML='<div class="ams-ms-label"></div><div class="ams-ms-bar" role="group"></div>';
  const barText=()=>{bar.firstChild.textContent=tr4('Minissetores','Minisectors','Mini-secteurs','Minisectores');bar.lastChild.setAttribute('aria-label',tr4('Delta por minissetor','Delta per minisector','Delta par mini-secteur','Delta por minisector'));};
  barText();document.addEventListener('ams:languagechange',barText);
  grid.prepend(bar);
  const segs=bar.querySelector('.ams-ms-bar');
  const build=()=>{
    const rows=body?[...body.querySelectorAll('tr.mini-sector-row')]:[];
    segs.textContent='';
    for(const tr of rows){
      const td=tr.children,name=td[0]?.textContent.trim()||'',range=(td[1]?.textContent||'').match(/([\d.]+)\D+([\d.]+)/);
      const delta=td[4];const s=document.createElement('button');s.type='button';
      s.className='ams-ms-seg '+(delta?.className||'');
      if(range)s.style.flexGrow=String(Math.max(.2,Number(range[2])-Number(range[1])));
      const tip=name+' · Δ '+(delta?.textContent.trim()||'—');s.title=tip;s.setAttribute('aria-label',tip);
      s.tabIndex=-1;s.addEventListener('click',()=>tr.click());
      segs.append(s);
    }
    bar.classList.toggle('ams-has-data',rows.length>0);
  };
  if(body)new MutationObserver(debounce(build,40)).observe(body,{childList:true});
  build();
}

/* 5 · Mapa da telemetria ajustado ao traçado (só o viewBox do SVG de trajectória) */
(()=>{
  let svg=null,lastVb='',ro=null;
  const fit=()=>{
    if(!svg||!svg.isConnected)return;
    const base=svg.querySelector('.trajectory-track-base');const box=svg.getBoundingClientRect();
    if(!base||box.width<20||box.height<20)return;
    let bb;try{bb=base.getBBox();}catch{return;}
    if(!(bb.width>0&&bb.height>0))return;
    const pad=Math.max(bb.width,bb.height)*.06;
    let x=bb.x-pad,y=bb.y-pad,w=bb.width+pad*2,h=bb.height+pad*2;
    const aspect=box.width/box.height;
    if(w/h>aspect){const nh=w/aspect;y-=(nh-h)/2;h=nh;}else{const nw=h*aspect;x-=(nw-w)/2;w=nw;}
    const vb=[x,y,w,h].map(n=>n.toFixed(2)).join(' ');
    if(svg.getAttribute('viewBox')!==vb){lastVb=vb;svg.setAttribute('viewBox',vb);svg.dataset.amsFit='1';}
  };
  const later=debounce(fit,30);
  const attach=()=>{
    const s=$('trajectoryCompareSvg');if(!s||s===svg)return;
    svg=s;
    new MutationObserver(m=>{if(m.some(x=>x.type==='childList'||(x.attributeName==='viewBox'&&svg.getAttribute('viewBox')!==lastVb)))later();}).observe(svg,{childList:true,attributes:true,attributeFilter:['viewBox']});
    ro?.disconnect();ro=new ResizeObserver(later);ro.observe(svg);
    later();
  };
  // o SVG é criado uma vez por engineering-ui.js; voltar a procurar só se ainda não existir.
  attach();if(!svg)document.addEventListener('DOMContentLoaded',attach,{once:true});
})();

/* 6 · Rádio: balões de conversa + perguntas rápidas */
(()=>{
  const hist=$('radioHistory');
  if(hist){
    const emptyText=()=>{hist.dataset.amsEmptyText=tr4('Sem conversa ainda. Prime o botão de rádio ou escolhe uma pergunta rápida.','No conversation yet. Press the radio button or pick a quick question.','Pas encore de conversation. Appuie sur le bouton radio ou choisis une question rapide.','Aún no hay conversación. Pulsa el botón de radio o elige una pregunta rápida.');};
    emptyText();document.addEventListener('ams:languagechange',emptyText);
    const fmt=d=>d.toLocaleTimeString((window.AMSi18n?.getLanguage?.()==='en'?'en-GB':'pt-PT'),{hour:'2-digit',minute:'2-digit'});
    const bubble=p=>{
      if(p.tagName!=='P'||p.classList.contains('ams-bubble'))return;
      const raw=p.textContent||'',i=raw.indexOf(': ');
      const who=i>0?raw.slice(0,i):tr4('Rádio','Radio','Radio','Radio'),text=i>0?raw.slice(i+2):raw;
      const driver=/piloto|pilote|driver|transcri/i.test(who);
      p.classList.add('ams-bubble',driver?'ams-driver':'ams-engineer');
      const meta=document.createElement('span');meta.className='ams-bubble-meta';
      const b=document.createElement('b');b.textContent=who;const now=new Date(),t=document.createElement('time');t.dateTime=now.toISOString();t.textContent=fmt(now);
      meta.append(b,t);
      const body=document.createElement('span');body.className='ams-bubble-text';body.textContent=text;
      p.replaceChildren(meta,body);
    };
    [...hist.children].forEach(bubble);
    new MutationObserver(m=>m.forEach(x=>x.addedNodes.forEach(n=>n.nodeType===1&&bubble(n)))).observe(hist,{childList:true});
  }
  const form=$('radioForm'),input=$('radioQuestion'),ask=$('radioAsk');
  if(form&&input){
    const chips=document.createElement('div');chips.className='ams-quick-chips';chips.setAttribute('role','group');
    const qs=[[['Combustível','Fuel','Carburant','Combustible'],['Quanto combustível tenho para o fim?','How much fuel do I have to the end?','Combien de carburant me reste-t-il jusqu’à la fin ?','¿Cuánto combustible tengo hasta el final?']],[['Pneus','Tyres','Pneus','Neumáticos'],['Como estão os pneus?','How are the tyres?','Comment sont les pneus ?','¿Cómo están los neumáticos?']],[['Ritmo','Pace','Rythme','Ritmo'],['Como está o meu ritmo?','How is my pace?','Comment est mon rythme ?','¿Cómo va mi ritmo?']],[['Gaps','Gaps','Écarts','Diferencias'],['Quais são os gaps à frente e atrás?','What are the gaps ahead and behind?','Quels sont les écarts devant et derrière ?','¿Cuáles son las diferencias delante y detrás?']],[['Onde perco tempo','Where I lose time','Où je perds du temps','Dónde pierdo tiempo'],['Onde estou a perder tempo?','Where am I losing time?','Où est-ce que je perds du temps ?','¿Dónde estoy perdiendo tiempo?']]];
    const label=()=>{chips.setAttribute('aria-label',tr4('Perguntas rápidas','Quick questions','Questions rapides','Preguntas rápidas'));chips.querySelectorAll('button').forEach((b,i)=>{b.textContent=tr4(...qs[i][0]);b.title=tr4(...qs[i][1]);});};
    for(const [,q] of qs){
      const b=document.createElement('button');b.type='button';
      b.addEventListener('click',()=>{if(ask?.disabled)return;input.value=tr4(...q);input.dispatchEvent(new Event('input',{bubbles:true}));form.requestSubmit?form.requestSubmit(ask||undefined):ask?.click();});
      chips.append(b);
    }
    form.append(chips);label();document.addEventListener('ams:languagechange',label);
    const sync=()=>chips.querySelectorAll('button').forEach(b=>b.disabled=!!ask?.disabled);
    if(ask)new MutationObserver(sync).observe(ask,{attributes:true,attributeFilter:['disabled']});
    sync();
  }
})();
})();
