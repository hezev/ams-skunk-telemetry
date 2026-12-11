// R115 (web): copied from the desktop 7.0.9 (R110) and extended with the web-only views and links.
// Local SVG drawings; keep the original buttons, labels and navigation handlers.
(()=>{
  'use strict';
  const sidebar=document.querySelector('.sidebar');if(!sidebar)return;
  const drawings={
    dashboard:['M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
    live:['M8 21V3h8v18','M8 8h8M8 13h8','M5 21h14'],
    telemetry:['M3 4v16h18','M5 13h3l2-7 4 12 3-8h4'],
    compare:['M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4'],
    apex:['M4 14v-3a8 8 0 0 1 16 0v3','M4 11H2v7h4v-7zm16 0h2v7h-4v-7zM20 18v2h-7m-3-1h3v2h-3z'],
    engineer:['M3 20V5m0 15h12M6 14l3-5 4 3','M20 14a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm-1 3 3 4'],
    records:['M7 3h10v6a5 5 0 0 1-10 0zM7 5H3v3a4 4 0 0 0 4 4m10-7h4v3a4 4 0 0 1-4 4M12 14v6m-4 1h8'],
    team:['M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM2 21v-3a6 6 0 0 1 12 0v3M17 4a4 4 0 0 1 0 8m0 3a5 5 0 0 1 5 5v1'],
    strategy:['M4 4v16','M7 7h6M10 12h8M7 17h5'],
    'setup-lab':['M14 3a6 6 0 0 0-7 7L2 15a3 3 0 0 0 4 4l5-5a6 6 0 0 0 7-7l-4 4-3-3z'],
    amsV6Settings:['M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z','M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'],
    desktopHelp:['M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z','M9 8a3 3 0 0 1 6 0c0 3-3 2-3 5m0 4v.1'],
    desktopPrivacy:['M12 2 3 6v6c0 5 9 10 9 10s9-5 9-10V6z','M8 12l3 3 5-6'],
    // R115 (web): views and links that only the web portal has.
    sessions:['M4 5h16v15H4z','M4 10h16M9 3v4m6-4v4'],
    laps:['M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z','M12 9v4l3 2','M10 2h4'],
    driver:['M12 3a8 8 0 0 0-8 8v3h16v-3a8 8 0 0 0-8-8z','M4 14v2a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-2','M8 11h8'],
    workspace:['M3 3h18v18H3z','M3 9h18M9 9v12'],
    home:['M3 11 12 3l9 8','M5 10v11h14V10','M10 21v-6h4v6'],
    help:['M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z','M9 8a3 3 0 0 1 6 0c0 3-3 2-3 5m0 4v.1'],
    privacy:['M12 2 3 6v6c0 5 9 10 9 10s9-5 9-10V6z','M8 12l3 3 5-6']
  };
  const ns='http://www.w3.org/2000/svg';
  function decorate(button){
    const key=button.dataset.view||button.dataset.desktopPage||button.dataset.amsSupport,paths=drawings[key];if(!paths)return;
    let label=button.querySelector('.ams-nav-name');
    if(!label||!button.querySelector('.ams-nav-icon')){
      const name=button.textContent.trim();if(!name)return;
      const svg=document.createElementNS(ns,'svg');svg.classList.add('ams-nav-icon');
      for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false'}))svg.setAttribute(key,value);
      for(const d of paths){const path=document.createElementNS(ns,'path');path.setAttribute('d',d);svg.append(path);}
      label=document.createElement('span');label.className='ams-nav-name';label.textContent=name;
      button.replaceChildren(svg,label);button.classList.add('ams-icon-button');
    }
    const name=label.textContent.trim();
    if(button.getAttribute('aria-label')!==name)button.setAttribute('aria-label',name);
    if(button.title!==name)button.title=name;
    if(button.classList.contains('active')){if(button.getAttribute('aria-current')!=='page')button.setAttribute('aria-current','page');}
    else button.removeAttribute('aria-current');
  }
  // R110: grupos Em direto · Análise · Equipa, com Definições em baixo. Reordena só quando
  // a ordem difere, para que o MutationObserver não entre em ciclo.
  const order=['dashboard','live','apex','telemetry','sessions','laps','compare','engineer','records','driver','team','strategy','setup-lab','workspace'];
  const groupStarts=new Set(['telemetry','driver']),bottom='amsV6Settings';
  function arrange(){
    const nav=sidebar.querySelector('#mainNav');if(!nav)return;
    const buttons=[...nav.children].filter(el=>el.matches('button[data-view]'));
    const rank=b=>{const i=order.indexOf(b.dataset.view);return b.dataset.view===bottom?order.length+1:i<0?order.length:i;};
    const wanted=[...buttons].sort((a,b)=>rank(a)-rank(b)||buttons.indexOf(a)-buttons.indexOf(b));
    if(wanted.some((b,i)=>b!==buttons[i])){const focused=wanted.find(b=>b===document.activeElement);wanted.forEach(b=>nav.append(b));focused?.focus({preventScroll:true});}
    for(const b of wanted){
      b.toggleAttribute('data-ams-nav-group-start',groupStarts.has(b.dataset.view));
      b.toggleAttribute('data-ams-nav-bottom',b.dataset.view===bottom);
    }
  }
  function update(){arrange();sidebar.querySelectorAll('#mainNav button,#desktopSupportNav button,.ams-support-nav a[data-ams-support]').forEach(decorate);}
  update();document.body.classList.add('ams-icon-navigation');
  let queued=false;
  new MutationObserver(()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;update();});})
    .observe(sidebar,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class']});
  document.addEventListener('ams:languagechange',update);
})();
