window.AMSAuth = {
  tr(pt,en){return window.AMSi18n?.getLanguage?.()==="en"?en:pt;},
  user:null,
  session:null,

  headers(token){
    const h={apikey:AMS_CONFIG.publishableKey,"Content-Type":"application/json"};
    if(token) h.Authorization="Bearer "+token;
    return h;
  },

  cookieName:"ams_login_hint",
  refreshTimer:null,

  // R115: the email hint stays in this browser (localStorage); it is no longer a cookie sent to the
  // server with every request. Any cookie left by older versions is removed.
  setLoginCookie(){
    const email=this.user?.email||this.session?.user?.email||"";
    document.cookie=this.cookieName+"=; Max-Age=0; Path=/; SameSite=Lax";
    if(!email)return;
    try{localStorage.setItem(this.cookieName,email);}catch{}
  },

  clearLoginCookie(){
    document.cookie=this.cookieName+"=; Max-Age=0; Path=/; SameSite=Lax";
    try{localStorage.removeItem(this.cookieName);}catch{}
  },

  loginHint(){
    try{return localStorage.getItem(this.cookieName)||"";}catch{return "";}
  },

  // R115: Supabase messages are mapped to generic text, so the page never reveals whether an
  // email already has an account.
  authError(res,data,kind){
    if(res.status===429)return new Error(this.tr("Demasiadas tentativas. Aguarda um pouco e tenta de novo.","Too many attempts. Wait a moment and try again."));
    if(kind==="signup")return new Error(this.tr("Não foi possível criar a conta. Confirma o email e usa uma palavra-passe com pelo menos 8 caracteres.","Unable to create the account. Check the email and use a password with at least 8 characters."));
    if(kind==="login")return new Error(this.tr("Email ou palavra-passe incorretos, ou email ainda por confirmar.","Wrong email or password, or email not confirmed yet."));
    const error=new Error(this.tr("Sessão expirada. Inicia sessão outra vez.","Session expired. Sign in again."));
    error.authRejected=res.status===400||res.status===401||res.status===403;
    return error;
  },

  save(session){
    this.session=session;
    if(session){
      localStorage.setItem("ams_auth_session",JSON.stringify(session));
      this.setLoginCookie();
    }else{
      localStorage.removeItem("ams_auth_session");
    }
  },

  startPersistence(){
    if(this.refreshTimer)clearInterval(this.refreshTimer);
    this.refreshTimer=setInterval(()=>{ if(this.session?.refresh_token)this.token(); },30*60*1000);
    document.addEventListener("visibilitychange",()=>{
      if(document.visibilityState==="visible"&&this.session?.refresh_token)this.token();
    });
  },

  async signup(email,password){
    const res=await fetch(AMS_CONFIG.supabaseUrl+"/auth/v1/signup",{
      method:"POST",
      headers:this.headers(),
      body:JSON.stringify({email,password})
    });
    const data=await res.json().catch(()=>({}));
    if(!res.ok) throw this.authError(res,data,"signup");
    if(data.access_token){
      data.expires_at=Math.floor(Date.now()/1000)+(data.expires_in||3600);
      this.user=data.user||null;
      this.save(data);
      this.render();
      document.dispatchEvent(new CustomEvent("ams-auth-changed",{detail:{user:this.user}}));
    }
    return data;
  },

  async login(email,password){
    const res=await fetch(AMS_CONFIG.supabaseUrl+"/auth/v1/token?grant_type=password",{
      method:"POST",headers:this.headers(),body:JSON.stringify({email,password})
    });
    const data=await res.json().catch(()=>({}));
    if(!res.ok) throw this.authError(res,data,"login");
    data.expires_at=Math.floor(Date.now()/1000)+(data.expires_in||3600);
    this.user=data.user||null;
    this.save(data);
    this.setLoginCookie();
    this.render();
    document.dispatchEvent(new CustomEvent("ams-auth-changed",{detail:{user:this.user}}));
    return data;
  },

  refresh(){
    if(this.refreshTask)return this.refreshTask;
    const expected=this.session?.refresh_token;
    this.refreshTask=this.refreshOnce(expected).finally(()=>{this.refreshTask=null;});
    return this.refreshTask;
  },
  // R115: tabs share one localStorage session. If another tab already rotated the refresh token,
  // adopt its fresh session instead of reusing the old token (which Supabase rejects as already used).
  adoptStoredSession(){
    try{
      const s=JSON.parse(localStorage.getItem("ams_auth_session")||"null");
      if(s?.access_token&&s.refresh_token&&s.refresh_token!==this.session?.refresh_token&&
         s.user?.id&&s.user.id===(this.session?.user?.id||this.user?.id)&&(!s.expires_at||s.expires_at>Date.now()/1000+60)){
        this.session=s;this.user=s.user||this.user;return true;
      }
    }catch{}
    return false;
  },
  async refreshOnce(expected){
    if(this.adoptStoredSession())return this.session;
    if(!this.session?.refresh_token) throw new Error(this.tr("Sessão expirada.","Session expired."));
    const res=await fetch(AMS_CONFIG.supabaseUrl+"/auth/v1/token?grant_type=refresh_token",{
      method:"POST",headers:this.headers(),body:JSON.stringify({refresh_token:this.session.refresh_token})
    });
    const data=await res.json().catch(()=>({}));
    if(!res.ok) throw this.authError(res,data,"refresh");
    data.expires_at=Math.floor(Date.now()/1000)+(data.expires_in||3600);
    if(this.session?.refresh_token!==expected)throw new Error('Sessão alterada durante renovação.');
    this.user=data.user||this.user;
    this.save(data);
    this.setLoginCookie();
    return data;
  },

  async token(){
    if(!this.session?.access_token) return null;
    if(this.session.expires_at && this.session.expires_at<Date.now()/1000+60){
      // R115: a rejected refresh token ends the session; a network error keeps it for a retry.
      try{ await this.refresh(); }catch(error){ if(error?.authRejected){ if(this.adoptStoredSession())return this.session.access_token; this.logout(); } return null; }
    }
    return this.session?.access_token||null;
  },

  async restore(){
    try{ this.session=JSON.parse(localStorage.getItem("ams_auth_session")||"null"); }catch{ this.session=null; }
    if(!this.session?.access_token){ this.render(); return null; }
    this.user=this.session.user||null;
    const token=await this.token();
    if(!token){this.render();document.dispatchEvent(new CustomEvent("ams-auth-changed",{detail:{user:this.user}}));return this.user;}
    try{
      const res=await fetch(AMS_CONFIG.supabaseUrl+"/auth/v1/user",{headers:this.headers(token)});
      if(res.status===401){this.logout(false);return null;}
      if(!res.ok) throw new Error();
      this.user=await res.json();
      this.setLoginCookie();
    }catch{
      // Offline startup retains the stored identity; authenticated requests still require a valid JWT.
      this.user=this.session?.user||null;
    }
    this.render();
    document.dispatchEvent(new CustomEvent("ams-auth-changed",{detail:{user:this.user}}));
    return this.user;
  },

  logout(notify=true){
    const token=this.session?.access_token;
    if(token){
      // R115: scope=local ends only this browser's session, not the desktop or Android apps.
      fetch(AMS_CONFIG.supabaseUrl+"/auth/v1/logout?scope=local",{
        method:"POST",
        headers:this.headers(token)
      }).catch(()=>{});
    }
    this.user=null;
    this.save(null);
    this.clearLoginCookie();
    this.render();
    if(notify) document.dispatchEvent(new CustomEvent("ams-auth-changed",{detail:{user:null}}));
  },

  render(){
    const loginBtn=document.getElementById("loginBtn");
    const userBox=document.getElementById("pilotUser");
    const userName=document.getElementById("pilotUserName");
    if(this.user){
      if(loginBtn) loginBtn.hidden=true;
      if(userBox) userBox.hidden=false;
      if(userName) userName.textContent=this.user.user_metadata?.pilot_name||this.user.user_metadata?.display_name||this.user.email?.split("@")[0]||this.tr("Piloto","Driver");
    }else{
      if(loginBtn) loginBtn.hidden=false;
      if(userBox) userBox.hidden=true;
    }
  },

  init(){
    const modal=document.getElementById("loginModal");
    const form=document.getElementById("loginForm");
    const error=document.getElementById("loginError");

    const hintedEmail=this.loginHint();
    const emailInput=document.getElementById("loginEmail");
    if(hintedEmail&&emailInput)emailInput.value=hintedEmail;

    document.getElementById("loginBtn")?.addEventListener("click",()=>{
      modal?.classList.add("open");
      if(hintedEmail&&emailInput&&!emailInput.value)emailInput.value=hintedEmail;
      emailInput?.focus();
    });
    document.getElementById("loginClose")?.addEventListener("click",()=>modal?.classList.remove("open"));
    document.getElementById("logoutBtn")?.addEventListener("click",()=>this.logout());
    modal?.addEventListener("click",e=>{if(e.target===modal)modal.classList.remove("open")});

    document.getElementById("signupBtn")?.addEventListener("click",async()=>{
      if(error) error.textContent="";
      const email=document.getElementById("loginEmail").value.trim();
      const password=document.getElementById("loginPassword").value;
      if(!email || !password){
        if(error) error.textContent=this.tr("Indica email e password para criar a conta.","Enter your email and password to create an account.");
        return;
      }
      try{
        const data=await this.signup(email,password);
        if(data.access_token){
          modal?.classList.remove("open");
          form?.reset();
        }else if(error){
          error.textContent=this.tr("Conta criada. Confirma o email e depois inicia sessão.","Account created. Confirm your email, then sign in.");
        }
      }catch(err){
        if(error) error.textContent=err.message;
      }
    });

    form?.addEventListener("submit",async e=>{
      e.preventDefault();
      if(error) error.textContent="";
      const submit=form.querySelector('button[type="submit"]');
      try{
        if(submit){submit.disabled=true;submit.textContent=this.tr("A entrar…","Signing in…");}
        await this.login(document.getElementById("loginEmail").value.trim(),document.getElementById("loginPassword").value);
        modal?.classList.remove("open"); form.reset();
      }catch(err){ if(error) error.textContent=err.message; }
      finally{ if(submit){submit.disabled=false;submit.textContent=this.tr("Entrar","Sign in");} }
    });

    this.startPersistence();
    this.restore();
  }
};
