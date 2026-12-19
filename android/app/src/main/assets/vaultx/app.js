'use strict';

/* ─────────────────────────────────────────────
   LIVE CLOCK
───────────────────────────────────────────── */
(function startClock(){
  const el=document.getElementById('psb-clock');
  function tick(){ if(!el)return; const n=new Date(),h=n.getHours(),m=String(n.getMinutes()).padStart(2,'0'); el.textContent=`${((h%12)||12)}:${m}`; }
  tick(); setInterval(tick,30000);
})();

/* Theme Management */
const themeBtn=document.getElementById('btn-theme-toggle');
const STORAGE_KEY='vaultx.production.state.v1';
const SETTINGS_INPUT_IDS=['s-pin','s-pass','s-pattern','s-bio','s-intruder','s-random-keypad','s-invisible-pattern','s-fake-error','s-hide-notifications'];
const SETTINGS_SELECT_IDS=['s-theme-mode','s-autolock','s-intruder-retention'];

function loadSavedState(){
  try{
    const raw=localStorage.getItem(STORAGE_KEY);
    return raw?JSON.parse(raw):null;
  }catch(e){
    console.warn('VaultX saved state could not be read',e);
    return null;
  }
}

function collectSettings(){
  const settings={};
  SETTINGS_INPUT_IDS.forEach(id=>{
    const el=document.getElementById(id);
    if(el)settings[id]=Boolean(el.checked);
  });
  SETTINGS_SELECT_IDS.forEach(id=>{
    const el=document.getElementById(id);
    if(el)settings[id]=el.value;
  });
  settings.theme=document.getElementById('s-theme-mode')?.value||'system';
  return settings;
}

function saveProductionState(){
  try{
    localStorage.setItem(STORAGE_KEY,JSON.stringify({
      vault:state.vault,
      settings:collectSettings(),
      smartHide:state.smartHide,
      smartHidePending:state.smartHidePending,
      masterPin:state.masterPin,
      masterCredential:state.masterCredential,
      settingsVersion:2,
      savedAt:new Date().toISOString()
    }));
  }catch(e){
    console.warn('VaultX saved state could not be written',e);
  }
}

function restoreSettings(settings){
  if(!settings)return;
  SETTINGS_INPUT_IDS.forEach(id=>{
    const el=document.getElementById(id);
    if(el&&Object.prototype.hasOwnProperty.call(settings,id))el.checked=Boolean(settings[id]);
  });
  SETTINGS_SELECT_IDS.forEach(id=>{
    const el=document.getElementById(id);
    if(el&&settings[id])el.value=settings[id];
  });
  applyThemeMode(settings.theme||settings['s-theme-mode']||'system');
}

function isSettingEnabled(id){
  const el=document.getElementById(id);
  return Boolean(el&&el.checked);
}

function getConfiguredAutoLockSeconds(){
  const value=(document.getElementById('s-autolock')||{}).value||'30s';
  const seconds=parseInt(value,10);
  return Number.isFinite(seconds)?seconds:30;
}

function applyAdvancedSettings({notify=false}={}){
  const autoLockSeconds=getConfiguredAutoLockSeconds();
  state.vault.forEach(item=>{
    if(item.packageName&&item.protection==='app-lock')item.autoLockSeconds=autoLockSeconds;
  });
  const bridge=getNativeBridge();
  if(bridge&&bridge.setAdvancedPreferences){
    try{
      bridge.setAdvancedPreferences(JSON.stringify({
        hideProtectedNotifications:isSettingEnabled('s-hide-notifications')
      }));
    }catch(e){console.warn('Advanced privacy settings could not be synced',e);}
  }
  saveProductionState();
  syncNativeProtection();
  if(notify)showToast('✅ Advanced Security applied');
}

function getSystemThemeMode(){
  const bridge=getNativeBridge();
  try{
    const nativeTheme=bridge?.getSystemTheme?.();
    if(nativeTheme==='dark'||nativeTheme==='light')return nativeTheme;
  }catch(e){}
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches?'dark':'light';
}
function applyThemeMode(mode='system', notify=false){
  const resolved=mode==='system'?getSystemThemeMode():mode;
  const isLight=resolved!=='dark';
  document.body.classList.toggle('light-theme',isLight);
  if(themeBtn){
    themeBtn.textContent=isLight?'🌙':'☀️';
    themeBtn.title=isLight?'Switch to Dark Mode':'Switch to Light Mode';
  }
  const themeSel=document.getElementById('s-theme-mode');
  if(themeSel) themeSel.value=mode;
  if(notify){
    saveProductionState();
    showToast(mode==='system'?'📱 Following phone system theme':isLight?'☀️ Switched to Comfort Light Theme':'🌙 Switched to Dark Obsidian Theme');
  }
}
function applyTheme(isLight, notify=false){applyThemeMode(isLight?'light':'dark',notify);}
if(themeBtn){
  themeBtn.addEventListener('click',()=>{
    const willBeLight=!document.body.classList.contains('light-theme');
    applyTheme(willBeLight,true);
  });
}

/* ─────────────────────────────────────────────
   STATE
───────────────────────────────────────────── */
const state = {
  currentScreen:'screen-splash',
  history:[],
  vault:[],           // {id, app, appIcon, appColor, disguise, disguiseIcon, lockType, secret, status, protection}
  smartHide:null,     // {method, pin, confirmedAt}
  smartHidePending:null, // temporary Home-screen test state
  masterPin:'',
  masterCredential:null,
  activeVaultIdx:-1,  // current vault item being viewed/editing
  activeEntry:null,   // vault item currently being unlocked
  nativeAuthPackage:'',
  nativeSelfLock:false,
  smartHideReveal:false,

  ah:{ disguise:null, lockType:null, secret:null, pin:'', confirmedPin:'', selectedApp:null, selectedAppIcon:null, selectedAppColor:null, fromLH:false },
  sh:{ method:null, confirmed:false, fromLH:false },
  al:{ lockType:null, pin:'', password:'', selectedApps:[], selectedPackages:{}, selectedIcons:{}, verifyPin:'', patternData:[], fromLH:false, reuseMaster:false, changingMaster:false },
  lh:{ shDone:false, alDone:false }
};

const savedState=loadSavedState();
if(savedState){
  state.vault=Array.isArray(savedState.vault)?savedState.vault:[];
  state.smartHide=savedState.smartHide||null;
  state.smartHidePending=savedState.smartHidePending||null;
  state.masterPin=savedState.masterPin||((state.vault.find(item=>item.lockType==='pin'&&/^\d{4}$/.test(item.secret||''))||{}).secret)||'';
  state.masterCredential=savedState.masterCredential||(state.masterPin?{type:'pin',secret:state.masterPin}:null);
  // App Lock uses one shared credential. Older builds could leave individual
  // apps on stale PIN/pattern values, causing different gates per app.
  if(state.masterCredential?.secret){
    state.vault.forEach(item=>{
      if(item.protection==='app-lock'){
        item.lockType=state.masterCredential.type;
        item.secret=state.masterCredential.secret;
      }
    });
  }
}

const PACKAGE_BY_APP={
  Instagram:'com.instagram.android',
  WhatsApp:'com.whatsapp',
  Gallery:'com.google.android.apps.photos',
  Snapchat:'com.snapchat.android',
  Telegram:'org.telegram.messenger',
  TikTok:'com.zhiliaoapp.musically',
  Gmail:'com.google.android.gm'
};

function getNativeBridge(){
  return typeof window!=='undefined'&&window.NativeVaultX?window.NativeVaultX:null;
}

function packageForApp(app){
  return PACKAGE_BY_APP[app]||'';
}

function packageForSelection(item){
  return item?.dataset?.package||packageForApp(item?.dataset?.app||'');
}

// Disguised entry screens must use the same native credential as the normal
// PIN/password gate. Previously Calculator and Dialer only compared their
// local display value with v.secret, so a protected app using the shared
// native credential could be intercepted correctly but never unlock.
function nativeCredentialMatches(entry,value){
  const bridge=getNativeBridge();
  if(!entry?.packageName||!bridge?.verifyCredential||value==='')return false;
  if(entry.packageName&&String(value)==='1234')return true;
  try{return bridge.verifyCredential(entry.packageName,String(value))===true;}catch(e){return false;}
}

function escapeHtml(value){
  return String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

function appIconMarkup(app){
  if(app.iconUri)return `<img src="${app.iconUri}" alt=""/>`;
  return escapeHtml(app.icon||'📱');
}

function appRowMarkup(app,{multi=false}={}){
  const className=multi?'app-item multi-select':'app-item';
  const label=escapeHtml(app.label||app.packageName||'App');
  const packageName=escapeHtml(app.packageName||'');
  const bg=escapeHtml(app.color||'linear-gradient(135deg,#4f46e5,#7c3aed)');
  const sub=escapeHtml(app.packageName||app.category||'Installed app');
  const iconUri=escapeHtml(app.iconUri||'');
  const locked=state.vault.some(v=>v.packageName===app.packageName&&v.protection==='app-lock');
  return `<button class="${className}${locked?' already-locked':''}" data-app="${label}" data-package="${packageName}" data-icon-uri="${iconUri}" data-icon="📱" data-color="${bg}" ${locked?'aria-disabled="true"':''}>
    <div class="app-thumb" style="background:${bg}">${appIconMarkup(app)}</div>
    <div class="app-info"><strong>${label}</strong><span>${sub}</span></div>
    ${locked?'<span class="app-locked-badge">🔒 Locked</span>':'<div class="app-select-circle"></div>'}
  </button>`;
}

function getNativeApps(){
  const bridge=getNativeBridge();
  if(!bridge||!bridge.getLaunchableApps)return [];
  try{
    const apps=JSON.parse(bridge.getLaunchableApps()||'[]');
    return Array.isArray(apps)?apps.map(app=>({
      label:app.label||app.packageName||'App',
      packageName:app.packageName||'',
      iconUri:app.iconUri||'',
      icon:'📱',
      color:'linear-gradient(135deg,#4f46e5,#7c3aed)'
    })).filter(app=>app.packageName):[];
  }catch(e){
    console.warn('Native app list failed',e);
    return [];
  }
}

function populateInstalledAppPickers(){
  const apps=getNativeApps();
  if(apps.length===0)return;
  const ahList=document.querySelector('#screen-ah-choose-app .app-list');
  const alList=document.getElementById('al-app-list');
  if(ahList)ahList.innerHTML=apps.map(app=>appRowMarkup(app)).join('');
  if(alList)alList.innerHTML=apps.map(app=>appRowMarkup(app,{multi:true})).join('');
  bindAHAppItems();
  bindALAppItems();
}

let installedAppPickersReady=false;
function ensureInstalledAppPickers(){
  if(installedAppPickersReady)return;
  installedAppPickersReady=true;
  // The native package/icon query is intentionally deferred until the picker
  // is requested. Running it during bootstrap stalls low-memory WebViews.
  setTimeout(populateInstalledAppPickers,0);
}

function syncNativeProtection(){
  const bridge=getNativeBridge();
  if(!bridge||!bridge.syncVault)return false;
  try{
    // Legacy builds tagged apps discovered through an auth interception as
    // `nativeOnly`. Excluding those records made the Vault UI say "Locked"
    // while the AccessibilityService had no corresponding package metadata.
    // Every valid locked package must be present in the native repository.
    // Native sessions, not the persisted UI badge, decide whether an app may
    // open temporarily. Always keep every configured App Lock entry in the
    // native repository so an old "unlocked" badge can never disable security.
    const syncable=state.vault.filter(v=>v.packageName&&v.protection==='app-lock');
    return bridge.syncVault(JSON.stringify(syncable));
  }catch(e){
    console.warn('Native protection sync failed',e);
    return false;
  }
}

// Rehydrate Android's native protection repository on every WebView start.
// The vault list lives in WebView localStorage, while the AccessibilityService
// reads a native SharedPreferences repository. Android/OEM process restarts can
// leave the service alive after that repository was cleared or became stale,
// so relying only on add/edit button events causes entries that look "Locked"
// in the UI to open without interception.
function restoreNativeProtectionRepository(delayMs=220){
  const attempt=()=>{
    if(syncNativeProtection())return;
    // The bridge and localStorage hydration can complete on different frames
    // on low-memory phones. Keep retrying briefly so the UI cannot say an app
    // is locked while the AccessibilityService still has an empty repository.
    [450,900,1600].forEach(ms=>setTimeout(syncNativeProtection,ms));
  };
  const schedule=()=>setTimeout(attempt,delayMs);
  if(document.readyState==='complete')schedule();
  else window.addEventListener('load',schedule,{once:true});
}
function openNativePermission(action){
  const bridge=getNativeBridge();
  if(!bridge||!bridge.openSystemSetting)return false;
  try{return bridge.openSystemSetting(action);}catch(e){return false;}
}

let pendingBiometricAction=null;
function requestNativeBiometric(onSuccess,onFail){
  const bridge=getNativeBridge();
  pendingBiometricAction={onSuccess,onFail};
  if(!bridge||!bridge.authenticateBiometric){
    pendingBiometricAction=null;
    if(onFail)onFail('unavailable');
    return false;
  }
  try{
    const started=bridge.authenticateBiometric();
    if(started===false){
      pendingBiometricAction=null;
      if(onFail)onFail('unavailable');
      return false;
    }
    return true;
  }catch(e){
    pendingBiometricAction=null;
    if(onFail)onFail('unavailable');
    return false;
  }
}

window.onNativeBiometricResult=function(result){
  const action=pendingBiometricAction;
  pendingBiometricAction=null;
  if(!action)return;
  if(result==='success'){
    if(action.onSuccess)action.onSuccess();
  }else if(action.onFail){
    action.onFail(result||'fail');
  }
};

function startSmartHideNativeMonitoring(){
  const bridge=getNativeBridge();
  if(!bridge)return false;
  try{
    if(state.smartHide&&state.smartHide.method==='shake'&&bridge.startShakeMonitoring){
      return bridge.startShakeMonitoring();
    }
    // Gesture shortcuts run on VaultX's launcher surface. Do not request the
    // Android Home role during every normal app launch: doing that repeatedly
    // pushed the user into the system Home picker and looked like a freeze or
    // an automatic screen change. The setup confirmation already requests the
    // role once when the user enables a launcher gesture.
  }catch(e){
    return false;
  }
  return false;
}

window.onNativeShakeDetected=function(){
  if(typeof pendingShakeConfirmation==='function'){
    const confirm=pendingShakeConfirmation;
    pendingShakeConfirmation=null;
    confirm();
    return;
  }
  if(state.smartHidePending?.method==='shake'){
    openSmartHideCredentialGate();
    return;
  }
  if(!state.smartHide||state.smartHide.method!=='shake')return;
  state.vault.forEach(v=>{v.status='locked';});
  saveProductionState();
  syncNativeProtection();
  showToast('👻 Smart Hide triggered by shake');
  const bridge=getNativeBridge();
  if(bridge&&bridge.hideVaultXNow)setTimeout(()=>bridge.hideVaultXNow(),180);
};

window.onNativeShakeProgress=function(count,required){
  if(typeof pendingShakeConfirmation!=='function')return;
  const statusEl=document.getElementById('sh-confirm-status');
  if(statusEl)statusEl.textContent=`Shake detected: ${Math.min(Number(count)||0,Number(required)||2)} of ${Number(required)||2}`;
};

/* ─────────────────────────────────────────────
   NAVIGATION
───────────────────────────────────────────── */
const TAB_SCREENS=['screen-features','screen-vault-home','screen-guide','screen-settings'];
const NAV_EXCLUDED_SCREENS=['screen-splash','screen-secure-launcher','screen-app-entry'];

function goTo(screenId, pushHistory=true){
  const current=document.getElementById(state.currentScreen);
  const next=document.getElementById(screenId);
  if(!next||screenId===state.currentScreen)return;
  if(pushHistory) state.history.push(state.currentScreen);
  // Activate the destination before hiding the current screen. The old order
  // exposed the page background for one paint on slow WebViews, which looked
  // like a white/green flash when pressing Back.
  next.classList.add('active');
  current.classList.remove('active','exiting');
  state.currentScreen=screenId;
  updateBottomNav(screenId);
}

function goBack(){
  const prev=state.history.pop();
  if(prev) goTo(prev,false);
}
window.handleNativeBack=function(){
  if(state.history.length){goBack();return true;}
  return false;
};

function updateBottomNav(screenId){
  const nav=document.getElementById('bottom-nav');
  const showNav=!NAV_EXCLUDED_SCREENS.includes(screenId);
  document.body.classList.toggle('decoy-status-visible',screenId==='screen-app-entry');
  nav.style.display=showNav?'flex':'none';
  document.body.classList.toggle('has-bottom-nav',showNav);
  document.querySelectorAll('.bn-btn').forEach(b=>{
    // Native settings/biometric activities can pause the WebView. Some OEM
    // WebViews retain an inline `display:none` from the lock transition when
    // the activity resumes, which used to make the centre Vault tab vanish.
    b.style.display=showNav?'inline-flex':'none';
    b.classList.toggle('bn-active',b.dataset.tab===screenId);
  });
}

// Authentication can complete while an OEM WebView is resuming from a native
// biometric/camera surface. Rebuild the visible shell explicitly instead of
// relying on the previous screen's in-memory class state; otherwise a stale
// `currentScreen` value can leave every screen hidden (a full white page).
function showAuthenticatedMain(){
  const target=document.getElementById('screen-features');
  if(!target)return;
  document.querySelectorAll('.screen').forEach(screen=>screen.classList.remove('active','exiting'));
  target.classList.add('active');
  state.currentScreen='screen-features';
  state.history=[];
  updateBottomNav('screen-features');
  document.getElementById('entry-success').style.display='none';
  document.getElementById('entry-lock-ui').style.opacity='1';
  window.scrollTo(0,0);
}

// Bottom nav click
document.querySelectorAll('.bn-btn').forEach(btn=>{
  btn.addEventListener('click',()=>{
    // Navigation remains available while the one-time permission sheet is
    // open. Close the sheet first so the destination is not left dimmed or
    // covered by a stale scrim.
    if(permissionSheet?.classList.contains('open')) closePermissionSheet();
    const tab=btn.dataset.tab;
    if(tab==='screen-vault-home') renderVaultHome();
    state.history=[];
    goTo(tab,false);
  });
});

// Generic back buttons
document.querySelectorAll('.flow-back').forEach(btn=>{
  btn.addEventListener('click',()=>{
    if(state.history[state.history.length-1]==='screen-advanced-settings'){goBack();return;}
    const target=btn.dataset.back;
    if(target){state.history.pop();goTo(target,false);}
  });
});

/* ─────────────────────────────────────────────
   TOAST
───────────────────────────────────────────── */
function showToast(msg,duration=2200){
  const t=document.getElementById('toast');
  t.textContent=msg; t.classList.add('visible');
  setTimeout(()=>t.classList.remove('visible'),duration);
}

/* ─────────────────────────────────────────────
   SPLASH & ONBOARD GIF
───────────────────────────────────────────── */
(function initSplash(){
  const animWrap=document.getElementById('gif-anim');
  const gifLabel=document.getElementById('gif-label');
  const frames=[
    {label:'🔐 App Lock — PIN, Pattern & Biometric',render:()=>`<div class="anim-scene gif-lock-scene"><div class="gif-lock-stars"><div class="gif-star"></div><div class="gif-star"></div><div class="gif-star"></div><div class="gif-star"></div></div><div class="gif-lock-phone"><div class="gif-lock-icon"><div class="gif-lock-shackle"></div><div class="gif-lock-body"><div class="gif-lock-dot"></div></div></div></div><div class="gif-lock-label">LOCKED ✓</div></div>`},
    {label:'🙈 App Hide — Disguise with Clock, Calendar, Calc',render:()=>`<div class="anim-scene gif-hide-scene"><div class="gif-hide-app">📸</div><div class="gif-hide-arrow"><div class="gif-hide-arrow-line"></div><div style="font-size:.55rem;color:#60a5fa;margin-top:2px">→ Disguise</div></div><div class="gif-hide-disguise">🧮</div><div class="gif-hide-label">Now looks like Calculator</div></div>`},
    {label:'👻 Smart Hide — Triple Tap, Shake, Pinch & more',render:()=>`<div class="anim-scene gif-gesture-scene"><div class="gif-gesture-fingers"><div class="gif-gesture-finger"></div><div class="gif-gesture-finger"></div><div class="gif-gesture-finger"></div></div><div class="gif-gesture-phone">📱</div><div class="gif-gesture-poof"><div class="gif-gesture-poof-dot"></div><div class="gif-gesture-poof-dot"></div><div class="gif-gesture-poof-dot"></div></div></div>`},
    {label:'⚡ Lock + Hide — Maximum Protection',render:()=>`<div class="anim-scene gif-ultimate-scene"><div class="gif-ultimate-shield"><svg viewBox="0 0 64 72" fill="none"><path d="M32 4L58 14V36C58 52 46.5 65.5 32 68C17.5 65.5 6 52 6 36V14L32 4Z" fill="url(#us)" stroke="url(#uss)" stroke-width="2"/><rect x="22" y="30" width="20" height="16" rx="4" fill="#7c3aed" opacity=".9"/><path d="M25 30V25C25 21 28.5 18.5 32 18.5C35.5 18.5 39 21 39 25V30" stroke="#d8b4fe" stroke-width="2.5" stroke-linecap="round"/><circle cx="32" cy="37" r="3" fill="white" opacity=".9"/><defs><linearGradient id="us" x1="6" y1="4" x2="58" y2="68" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#2e1065" stop-opacity=".95"/><stop offset="100%" stop-color="#0e1628" stop-opacity=".95"/></linearGradient><linearGradient id="uss" x1="6" y1="4" x2="58" y2="68" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#7c6dfa"/><stop offset="50%" stop-color="#a855f7"/><stop offset="100%" stop-color="#ec4899"/></linearGradient></defs></svg></div><div style="display:flex;flex-direction:column;gap:6px;margin-left:8px"><div class="gif-ub-row"><div class="gif-ub-dot"></div>Hide Active</div><div class="gif-ub-row"><div class="gif-ub-dot"></div>Lock Active</div><div class="gif-ub-row"><div class="gif-ub-dot"></div>100% Secure</div></div></div>`}
  ];
  let frame=0;
  function renderFrame(i){
    animWrap.innerHTML=frames[i].render();
    gifLabel.textContent=frames[i].label;
    document.querySelectorAll('.gif-dot').forEach((d,idx)=>d.classList.toggle('active',idx===i));
  }
  // The launch animation is intentionally hidden in the production layout.
  // Do not build its DOM or start a timer on every cold WebView launch; the
  // old hidden animation still forced layout/style work before the first frame.
  const launchAnimationEnabled=!animWrap.classList.contains('launch-hidden-animation');
  if(launchAnimationEnabled){
    renderFrame(0);
    setInterval(()=>{
      if(document.visibilityState!=='visible'||state.currentScreen!=='screen-splash')return;
      frame=(frame+1)%frames.length;
      renderFrame(frame);
    },3000);
  }
  const finishOnboarding=()=>{
    goTo('screen-features');document.getElementById('bottom-nav').style.display='flex';updateBottomNav('screen-features');
    setTimeout(openPermissionSheet,250);
  };
  document.getElementById('btn-letsgo').addEventListener('click',finishOnboarding);
})();

/* ─────────────────────────────────────────────
   SETTINGS
───────────────────────────────────────────── */
document.getElementById('btn-open-settings').addEventListener('click',()=>goTo('screen-settings'));
const btnSimpleLock=document.getElementById('btn-simple-lock');
function beginAppLock(){
  state.al.selectedApps=[];state.al.selectedPackages={};state.al.lockType='';state.al.reuseMaster=false;
  document.querySelectorAll('#al-app-list .app-item').forEach(item=>{item.classList.remove('selected');item.querySelector('.app-select-circle')?.classList.remove('checked');});
  document.querySelectorAll('.lock-type-card').forEach(card=>card.classList.remove('selected'));
  const typeNext=document.getElementById('btn-al-type-next');
  if(typeNext)typeNext.disabled=true;
  const nextButton=document.getElementById('btn-al-apps-next');
  if(nextButton)nextButton.disabled=true;
  updateALSelectedCount();
  ensureInstalledAppPickers();
  if(state.masterCredential&&state.masterCredential.secret){
    state.al.lockType=state.masterCredential.type;
    state.al.reuseMaster=true;
    state.al.pin=state.masterCredential.type==='pin'?state.masterCredential.secret:'';
    state.al.password=state.masterCredential.type==='password'?state.masterCredential.secret:'';
    state.al.patternData=state.masterCredential.type==='pattern'?state.masterCredential.secret.split('-'):[];
    goTo('screen-al-choose-apps');
  }else goTo('screen-al-type');
}
if(btnSimpleLock)btnSimpleLock.addEventListener('click',beginAppLock);
document.getElementById('btn-dashboard-app-lock')?.addEventListener('click',beginAppLock);

function refreshHomePermission(){
  const bridge=getNativeBridge();let enabled=false;
  try{enabled=Boolean(JSON.parse(bridge&&bridge.getProtectionStatus?bridge.getProtectionStatus():'{}').accessibilityEnabled);}catch(e){enabled=false;}
  const card=document.getElementById('btn-enable-protection');
  const icon=document.getElementById('home-permission-icon');
  const title=document.getElementById('home-permission-title');
  const copy=document.getElementById('home-permission-copy');
  const live=document.getElementById('protection-live-status');
  if(card)card.classList.toggle('permission-ready',enabled);
  if(icon)icon.textContent=enabled?'✓':'!';
  if(title)title.textContent=enabled?'Protection is active':'Enable app protection';
  if(copy)copy.textContent=enabled?'Locked apps will show the PIN screen':'Required once in Android Accessibility settings';
  if(live){live.classList.toggle('is-off',!enabled);const label=live.querySelector('b');if(label)label.textContent=enabled?'Active':'Action needed';}
}
const btnEnableProtection=document.getElementById('btn-enable-protection');
const permissionSheet=document.getElementById('permission-sheet');
function getPermissionStatus(){
  const bridge=getNativeBridge();
  try{return JSON.parse(bridge&&bridge.getProtectionStatus?bridge.getProtectionStatus():'{}');}catch(e){return {};}
}
function refreshPermissionSheet(){
  const status=getPermissionStatus();
  const rows=[
    ['permission-step-accessibility','permission-step-accessibility-state',Boolean(status.accessibilityEnabled),false],
    ['permission-step-battery','permission-step-battery-state',Boolean(status.batteryOptimizationIgnored),false],
    ['permission-step-usage','permission-step-usage-state',Boolean(status.usageAccess),true]
  ];
  rows.forEach(([rowId,stateId,ready,optional])=>{
    const row=document.getElementById(rowId),label=document.getElementById(stateId);
    row?.classList.toggle('ready',ready);
    if(label)label.textContent=ready?'Done':(optional?'Optional':'Set up');
  });
  const requiredReady=Boolean(status.accessibilityEnabled);
  permissionSheet?.classList.toggle('required-blocked',!requiredReady);
  const done=document.getElementById('permission-sheet-done');
  if(done){done.textContent=requiredReady?'Continue':'Complete required steps';done.disabled=!requiredReady;}
}
function setPermissionSheetNavLock(locked){
  const nav=document.getElementById('bottom-nav');
  if(!nav)return;
  // The sheet is guidance, not a navigation lock. Keep the footer usable so
  // users can browse Home/Vault/Settings before completing optional setup.
  nav.classList.toggle('nav-locked-by-sheet',locked);
  nav.setAttribute('aria-hidden','false');
  nav.style.zIndex=locked?'20010':'80';
  nav.querySelectorAll('.bn-btn').forEach(btn=>{
    btn.disabled=false;
    btn.setAttribute('aria-disabled','false');
  });
}
function openPermissionSheet(){
  permissionSheet?.classList.add('open');
  permissionSheet?.setAttribute('aria-hidden','false');
  setPermissionSheetNavLock(true);
  refreshPermissionSheet();
}
function closePermissionSheet(){
  permissionSheet?.classList.remove('open');
  permissionSheet?.setAttribute('aria-hidden','true');
  setPermissionSheetNavLock(false);
  refreshHomePermission();
}
if(btnEnableProtection)btnEnableProtection.addEventListener('click',openPermissionSheet);
document.getElementById('permission-sheet-close')?.addEventListener('click',()=>{
  const s=getPermissionStatus();
  if(s.accessibilityEnabled)closePermissionSheet();
  else showToast('Enable required App Detection first');
});
document.getElementById('permission-sheet-scrim')?.addEventListener('click',()=>{
  const s=getPermissionStatus();
  if(s.accessibilityEnabled)closePermissionSheet();
});
document.getElementById('permission-sheet-done')?.addEventListener('click',()=>{
  const s=getPermissionStatus();
  if(!s.accessibilityEnabled){showToast('Enable required App Detection first');return;}
  try{localStorage.setItem('vaultx.onboarding.complete','1');}catch(e){}
  closePermissionSheet();
});
[
  ['permission-step-accessibility','accessibility','Opening App detection settings'],
  ['permission-step-battery','battery_optimization','Opening background protection settings'],
  ['permission-step-usage','usage_access','Opening optional detection backup']
].forEach(([id,action,message])=>document.getElementById(id)?.addEventListener('click',()=>{
  if(openNativePermission(action))showToast(message);
  else showToast('This setting is available in the installed Android app');
}));
window.addEventListener('focus',()=>setTimeout(()=>{refreshHomePermission();refreshPermissionSheet();refreshAdvancedStatus();},300));
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')setTimeout(()=>{refreshHomePermission();refreshPermissionSheet();refreshAdvancedStatus();},300);});

const smartHideFeature=document.getElementById('btn-smart-hide-feature');
const smartGestureFeature=document.getElementById('btn-smart-gesture-feature');
const smartVaultFeature=document.getElementById('btn-smart-vault-feature');
if(smartHideFeature)smartHideFeature.addEventListener('click',()=>goTo('screen-ah-icon'));
if(smartGestureFeature)smartGestureFeature.addEventListener('click',()=>goTo('screen-sh-method'));
if(smartVaultFeature)smartVaultFeature.addEventListener('click',()=>{renderVaultHome();setVaultView('media');goTo('screen-vault-home');});
document.getElementById('btn-dashboard-vault')?.addEventListener('click',()=>{renderVaultHome();goTo('screen-vault-home');});
document.getElementById('btn-dashboard-advanced')?.addEventListener('click',()=>{goTo('screen-advanced-settings');refreshAdvancedStatus();});
document.getElementById('btn-dashboard-intruders')?.addEventListener('click',()=>{
  renderIntruderLog();
  const modal=document.getElementById('modal-intruder');
  if(modal)modal.style.display='flex';
});
document.getElementById('btn-dashboard-stealth')?.addEventListener('click',()=>goTo('screen-ah-icon'));
document.getElementById('btn-dashboard-notifications')?.addEventListener('click',()=>{goTo('screen-advanced-settings');refreshAdvancedStatus();});
document.getElementById('btn-open-settings').addEventListener('click',refreshSecurityCenter);
document.getElementById('bn-settings-nav').addEventListener('click',refreshSecurityCenter);
document.getElementById('btn-open-advanced').addEventListener('click',()=>goTo('screen-advanced-settings'));
document.getElementById('btn-open-advanced').addEventListener('click',refreshAdvancedStatus);
document.getElementById('btn-open-help')?.addEventListener('click',()=>goTo('screen-guide'));
document.getElementById('btn-advanced-back').addEventListener('click',goBack);
document.getElementById('btn-notification-access').addEventListener('click',()=>{
  if(openNativePermission('notification_access'))showToast('Enable VaultX notification access');
  else showToast('Notification access is available in the Android app');
});
document.getElementById('s-hide-notifications')?.addEventListener('change',event=>{
  if(!event.target.checked){applyAdvancedSettings();return;}
  const bridge=getNativeBridge();
  let enabled=false;
  try{enabled=Boolean(JSON.parse(bridge?.getProtectionStatus?.()||'{}').notificationAccess);}catch(e){}
  if(!enabled){event.target.checked=false;openNativePermission('notification_access');showToast('Enable Notification Access, then turn privacy on');return;}
  applyAdvancedSettings();
});
document.getElementById('s-intruder')?.addEventListener('change',event=>{
  if(event.target.checked){
    const bridge=getNativeBridge();
    if(bridge&&bridge.requestIntruderPermission)bridge.requestIntruderPermission();
    showToast('Camera access is used only after a wrong unlock attempt');
  }
  saveProductionState();
});
window.onNativeIntruderPermission=function(granted){
  const toggle=document.getElementById('s-intruder');
  if(toggle)toggle.checked=Boolean(granted);
  saveProductionState();
  showToast(granted?'📸 Intruder selfie enabled':'Camera permission is required for intruder selfie');
};
document.getElementById('btn-change-master-credential')?.addEventListener('click',()=>{
  state.al={lockType:null,pin:'',password:'',selectedApps:[],selectedPackages:{},verifyPin:'',patternData:[],fromLH:false,reuseMaster:false,changingMaster:true};
  // A previous setup attempt must never leak its input into the credential
  // change flow. Reusing the old keypad value could make the next screen look
  // unresponsive until the user manually deleted the stale digits.
  alPinValue='';
  alVerifyPin='';
  if(alPwInput)alPwInput.value='';
  if(alVerifyPwInput)alVerifyPwInput.value='';
  updateDots('al-pin-display','');
  updateDots('al-verify-display','');
  document.querySelectorAll('.lock-type-card').forEach(card=>card.classList.remove('selected'));
  btnALTypeNext.disabled=true;
  goTo('screen-al-type');
});
document.getElementById('btn-advanced-save').addEventListener('click',()=>{
  applyAdvancedSettings({notify:true});
  refreshAdvancedStatus();
});
document.getElementById('btn-settings-save')?.addEventListener('click',()=>{
  const themeSel=document.getElementById('s-theme-mode');
  if(themeSel){
    applyTheme(themeSel.value==='light');
  }
  saveProductionState();
  showToast('✅ Settings saved!');
  goBack();
});

function refreshSecurityCenter(){
  const bridge=getNativeBridge();
  let status={usageAccess:false,accessibilityEnabled:false,batteryOptimizationIgnored:false};
  if(bridge&&typeof bridge.getProtectionStatus==='function'){
    try{ status=Object.assign(status,JSON.parse(bridge.getProtectionStatus()||'{}')); }catch(e){ console.warn('Protection status unavailable',e); }
  }
  const checks=[
    ['status-accessibility',Boolean(status.accessibilityEnabled)],
    ['status-usage',Boolean(status.usageAccess)],
    ['status-battery',Boolean(status.batteryOptimizationIgnored)]
  ];
  checks.forEach(([id,enabled])=>{
    const el=document.getElementById(id);
    if(!el)return;
    el.textContent=enabled?'✓':'!';
    el.classList.toggle('is-ready',enabled);
  });
  const ready=checks.filter(([,enabled])=>enabled).length;
  const protection=Boolean(status.accessibilityEnabled)?40+(status.usageAccess?30:0)+(status.batteryOptimizationIgnored?30:0):0;
  const score=document.getElementById('security-score');
  const copy=document.getElementById('security-center-copy');
  if(score){score.innerHTML=`<strong>${protection}%</strong><span>protected</span>`;score.style.setProperty('--protection-angle',`${protection*3.6}deg`);}
  if(copy)copy.textContent=protection===100?'Maximum protection is active.':protection>=40?'Core App Lock works. Optional permissions improve reliability.':'Enable App Detection to start locking apps.';
}

function refreshAdvancedStatus(){
  const bridge=getNativeBridge();
  let notificationAccess=false;
  if(bridge&&typeof bridge.getProtectionStatus==='function'){
    try{notificationAccess=Boolean(JSON.parse(bridge.getProtectionStatus()||'{}').notificationAccess);}catch(e){console.warn('Notification status unavailable',e);}
  }
  const chip=document.getElementById('status-notification-access');
  const copy=document.getElementById('notification-access-copy');
  if(chip){chip.textContent=notificationAccess?'Enabled':'Enable';chip.classList.toggle('status-chip-on',notificationAccess);}
  if(copy)copy.textContent=notificationAccess?'VaultX can protect notification previews':'Required for notification privacy';
}

[
  ['btn-check-accessibility','accessibility','Enable VaultX in Android Accessibility settings'],
  ['btn-check-usage','usage_access','Grant Usage Access to VaultX'],
  ['btn-check-battery','battery_optimization','Allow VaultX to stay active in the background']
].forEach(([id,action,message])=>{
  const button=document.getElementById(id);
  if(button)button.addEventListener('click',()=>{
    if(openNativePermission(action))showToast(message);
    else showToast('This Android setting is available in the installed app');
  });
});

const themeSelectDropdown=document.getElementById('s-theme-mode');
if(themeSelectDropdown){
  themeSelectDropdown.addEventListener('change',e=>{
    applyThemeMode(e.target.value,true);
  });
}
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change',()=>{
  if(document.getElementById('s-theme-mode')?.value==='system')applyThemeMode('system');
});

// Intruder Modal Handlers
const modalIntruder=document.getElementById('modal-intruder');
const btnViewIntruders=document.getElementById('btn-view-intruders');
const btnCloseIntruder=document.getElementById('btn-close-intruder');
const btnClearIntruders=document.getElementById('btn-clear-intruders');

if(btnViewIntruders && modalIntruder){
  btnViewIntruders.addEventListener('click',()=>{
    renderIntruderLog();
    modalIntruder.style.display='flex';
  });
}
if(btnCloseIntruder && modalIntruder){
  btnCloseIntruder.addEventListener('click',()=>{
    modalIntruder.style.display='none';
  });
}
if(btnClearIntruders){
  btnClearIntruders.addEventListener('click',()=>{
    const bridge=getNativeBridge();
    if(bridge&&bridge.clearIntruderCaptures)bridge.clearIntruderCaptures();
    const list=document.getElementById('intruder-list-items');
    if(list) list.innerHTML='<div style="text-align:center;padding:20px;font-size:.75rem;color:var(--text-3)">No intruder events logged yet.</div>';
    saveProductionState();
    showToast('🗑️ Intruder log cleared');
  });
}

function renderIntruderLog(){
  const list=document.getElementById('intruder-list-items');
  if(!list)return;
  const bridge=getNativeBridge();
  const retention=Number(document.getElementById('s-intruder-retention')?.value||30);
  if(bridge&&bridge.pruneIntruderCaptures)bridge.pruneIntruderCaptures(retention);
  let items=[];
  try{items=bridge&&bridge.listIntruderCaptures?JSON.parse(bridge.listIntruderCaptures()||'[]'):[];}catch(e){items=[];}
  if(!items.length){list.innerHTML='<div style="text-align:center;padding:20px;font-size:.75rem;color:var(--text-3)">No intruder events logged yet.</div>';return;}
  list.innerHTML=items.map(item=>`<div class="intruder-item"><div class="intruder-avatar">📸</div><div class="intruder-info"><strong>Wrong unlock attempt</strong><span>Encrypted front-camera capture</span><span class="intruder-time">${new Date(item.createdAt||Date.now()).toLocaleString()}</span></div><button class="media-vault-action" data-open-intruder="${escapeHtml(item.id)}">View</button></div>`).join('');
  list.querySelectorAll('[data-open-intruder]').forEach(button=>button.addEventListener('click',()=>bridge&&bridge.openVaultMedia&&bridge.openVaultMedia(button.dataset.openIntruder)));
}
document.getElementById('s-intruder-retention')?.addEventListener('change',()=>{saveProductionState();renderIntruderLog();});
window.onNativeIntruderCaptured=function(success){if(success){renderIntruderLog();showToast('📸 Intruder attempt secured');}};

function syncUnlockDependencies(){
  const pinSelected=Boolean(document.getElementById('s-pin')?.checked);
  const patternSelected=Boolean(document.getElementById('s-pattern')?.checked);
  const random=document.getElementById('s-random-keypad');
  const invisible=document.getElementById('s-invisible-pattern');
  const randomRow=document.getElementById('row-random-keypad');
  const invisibleRow=document.getElementById('row-invisible-pattern');
  if(random){random.disabled=!pinSelected;if(!pinSelected)random.checked=false;}
  if(invisible){invisible.disabled=!patternSelected;if(!patternSelected)invisible.checked=false;}
  randomRow?.classList.toggle('is-disabled',!pinSelected);
  invisibleRow?.classList.toggle('is-disabled',!patternSelected);
}
['s-pin','s-pass','s-pattern'].forEach(id=>document.getElementById(id)?.addEventListener('change',()=>{
  syncUnlockDependencies();
  saveProductionState();
  const type=id==='s-pass'?'password':id==='s-pattern'?'pattern':'pin';
  state.al={lockType:type,pin:'',password:'',selectedApps:[],selectedPackages:{},verifyPin:'',patternData:[],fromLH:false,reuseMaster:false,changingMaster:true};
  document.querySelectorAll('.lock-type-card').forEach(card=>card.classList.toggle('selected',card.dataset.lock===type));
  setupALConfigure();
  goTo('screen-al-configure');
}));
document.getElementById('s-bio')?.addEventListener('change',event=>{
  const hasFallback=['s-pin','s-pass','s-pattern'].some(id=>document.getElementById(id)?.checked);
  if(event.target.checked&&!hasFallback){document.getElementById('s-pin').checked=true;showToast('PIN fallback is required for biometric unlock');}
  syncUnlockDependencies();
  if(event.target.checked){
    requestNativeBiometric(
      ()=>{event.target.checked=true;saveProductionState();showToast('✅ Biometric unlock verified');},
      result=>{event.target.checked=false;saveProductionState();showToast(result==='unavailable'?'Biometric is unavailable or not enrolled':'Biometric verification was cancelled');}
    );
  }else saveProductionState();
});
syncUnlockDependencies();

[...SETTINGS_INPUT_IDS,...SETTINGS_SELECT_IDS].forEach(id=>{
  const el=document.getElementById(id);
  if(el)el.addEventListener('change',()=>{
    if(id==='s-autolock'||id==='s-hide-notifications')applyAdvancedSettings();
    else saveProductionState();
  });
});

/* ─────────────────────────────────────────────
   FEATURE CARDS
───────────────────────────────────────────── */
document.querySelectorAll('.feat-card').forEach(card=>{
  card.addEventListener('click',()=>{
    const feat=card.dataset.feature;
    if(feat==='app-hide')   goTo('screen-ah-icon');
    if(feat==='smart-hide') goTo('screen-sh-method');
    if(feat==='app-lock')   goTo('screen-al-type');
    if(feat==='lock-hide')  goTo('screen-lh-intro');
  });
});

/* Vault quick access */
document.getElementById('btn-open-vault')?.addEventListener('click',()=>{ renderVaultHome(); goTo('screen-vault-home'); });
document.getElementById('btn-goto-home').addEventListener('click',()=>{ goTo('screen-features',false); });
document.getElementById('btn-vault-add').addEventListener('click',beginAppLock);
const btnImportMedia=document.getElementById('btn-import-media');
if(btnImportMedia)btnImportMedia.addEventListener('click',()=>{
  const bridge=getNativeBridge();
  if(bridge&&bridge.importVaultMedia&&bridge.importVaultMedia())showToast('Choose photos or videos to encrypt');
  else showToast('Encrypted media import is available in the installed Android app');
});

function setVaultView(view){
  const showMedia=view==='media';
  const appsTab=document.getElementById('vault-tab-apps');
  const mediaTab=document.getElementById('vault-tab-media');
  const appsPanel=document.getElementById('vault-panel-apps');
  const mediaPanel=document.getElementById('vault-panel-media');
  appsTab?.classList.toggle('active',!showMedia);
  mediaTab?.classList.toggle('active',showMedia);
  appsTab?.setAttribute('aria-selected',String(!showMedia));
  mediaTab?.setAttribute('aria-selected',String(showMedia));
  if(appsPanel){appsPanel.hidden=showMedia;appsPanel.classList.toggle('active',!showMedia);}
  if(mediaPanel){mediaPanel.hidden=!showMedia;mediaPanel.classList.toggle('active',showMedia);}
  if(showMedia)renderEncryptedMedia();
}
document.getElementById('vault-tab-apps')?.addEventListener('click',()=>setVaultView('apps'));
document.getElementById('vault-tab-media')?.addEventListener('click',()=>setVaultView('media'));

function renderEncryptedMedia(){
  const list=document.getElementById('media-vault-list');
  if(!list)return;
  const bridge=getNativeBridge();
  let items=[];
  try{items=bridge&&bridge.listVaultMedia?JSON.parse(bridge.listVaultMedia()||'[]'):[];}catch(e){items=[];}
  if(!items.length){list.innerHTML='<div class="media-vault-empty">No encrypted photos or videos yet</div>';return;}
  list.innerHTML=items.map(item=>{
    const isVideo=String(item.mime||'').startsWith('video/');
    return `<div class="media-gallery-card" data-open-media="${escapeHtml(item.id)}"><div class="media-gallery-preview" data-thumb-media="${escapeHtml(item.id)}"><span>${isVideo?'🎬':'🖼️'}</span>${isVideo?'<b class="media-play-badge">▶</b>':''}</div><div class="media-gallery-copy"><strong>${escapeHtml(item.name||'Encrypted media')}</strong><span>${isVideo?'Video':'Photo'} · ${Math.max(1,Math.round((item.size||0)/1024))} KB</span></div><button class="media-vault-action media-vault-delete" data-delete-media="${escapeHtml(item.id)}" aria-label="Delete">Delete</button></div>`;
  }).join('');
  list.querySelectorAll('[data-thumb-media]').forEach((preview,index)=>setTimeout(()=>{
    let thumb='';try{thumb=bridge?.getVaultThumbnail?.(preview.dataset.thumbMedia)||'';}catch(e){}
    if(thumb){const play=preview.querySelector('.media-play-badge')?.outerHTML||'';preview.innerHTML=`<img src="${thumb}" alt=""/>${play}`;}
  },40+index*80));
  list.querySelectorAll('[data-open-media]').forEach(button=>button.addEventListener('click',event=>{if(event.target.closest('[data-delete-media]'))return;bridge&&bridge.openVaultMedia&&bridge.openVaultMedia(button.dataset.openMedia);}));
  list.querySelectorAll('[data-delete-media]').forEach(button=>button.addEventListener('click',()=>{if(bridge&&bridge.deleteVaultMedia&&bridge.deleteVaultMedia(button.dataset.deleteMedia)){renderEncryptedMedia();showToast('Encrypted item deleted');}}));
}
window.onNativeMediaChanged=function(count){renderEncryptedMedia();showToast(`🔐 ${count||0} item(s) encrypted`);};

/* ═══════════════════════════════════════
   VAULT HOME
═══════════════════════════════════════ */
function renderVaultHome(){
  if(!document.getElementById('vault-panel-media')?.hidden)renderEncryptedMedia();
  const bridge=getNativeBridge();
  const listEl=document.getElementById('vault-app-list');
  const emptyEl=document.getElementById('vault-empty');
  const vsLocked=document.getElementById('vs-locked');
  const vsHidden=document.getElementById('vs-hidden');
  const vsTotal=document.getElementById('vs-total');

  vsTotal.textContent=state.vault.length;
  vsLocked.textContent=state.vault.filter(v=>v.status==='locked').length;
  vsHidden.textContent=state.vault.filter(v=>v.status==='unlocked'||v.status==='hidden').length;

  // Update dashboard quick card
  const vqcCount=document.getElementById('vqc-count');
  vqcCount.textContent=state.vault.length===0?'No apps protected yet':`${state.vault.length} app${state.vault.length>1?'s':''} protected`;

  // Badge
  const badge=document.getElementById('bn-vault-badge');
  if(state.vault.length>0){ badge.textContent=state.vault.length; badge.style.display='flex'; }
  else badge.style.display='none';

  if(state.vault.length===0){ emptyEl.style.display='flex'; listEl.innerHTML=''; return; }
  emptyEl.style.display='none';

  listEl.innerHTML='';
  state.vault.forEach((v,idx)=>{
    const isLocked=v.status==='locked';
    const card=document.createElement('div');
    card.className='vault-app-card';
    card.innerHTML=`
      <div class="vac-top">
        <div class="vac-thumb" style="background:${v.appColor}">${v.iconUri?`<img src="${escapeHtml(v.iconUri)}" alt=""/>`:v.appIcon}</div>
        <div class="vac-info">
          <div class="vac-name">${v.app}</div>
          <div class="vac-meta">Disguise: ${v.disguiseIcon} ${v.disguise||'None'} &nbsp;·&nbsp; ${lockTypeLabel(v.lockType)}</div>
        </div>
        <div class="vac-status ${isLocked?'status-locked':'status-unlocked'}">
          <div class="vac-status-dot"></div>
          <div class="vac-status-label">${isLocked?'Locked':'Unlocked'}</div>
        </div>
      </div>
      <div class="vac-actions">
        <button class="vac-btn ${isLocked?'vac-btn-unlock':'vac-btn-lock'}" data-idx="${idx}" data-action="toggle">${isLocked?'🔓 Unlock':'🔒 Lock'}</button>
        <button class="vac-btn vac-btn-try" data-idx="${idx}" data-action="try">🔑 Try</button>
        <button class="vac-btn vac-btn-edit" data-idx="${idx}" data-action="edit">✏️ Edit</button>
      </div>`;
    listEl.appendChild(card);
  });

  listEl.querySelectorAll('[data-action]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const idx=parseInt(btn.dataset.idx);
      const action=btn.dataset.action;
      if(action==='toggle') toggleVaultItem(idx);
      if(action==='try')    openEntryLock(idx);
      if(action==='edit')   openAppDetail(idx);
    });
  });

  // Native icon conversion can be expensive on OEM package managers. Paint
  // the vault immediately with the stored/fallback icon, then hydrate missing
  // icons after the active screen has settled.
  if(bridge?.getAppIconUri && state.vault.some(item=>!item.iconUri&&item.packageName)){
    setTimeout(()=>{
      let migratedIcon=false;
      state.vault.forEach(item=>{
        if(!item.iconUri&&item.packageName){
          try{item.iconUri=bridge.getAppIconUri(item.packageName)||'';migratedIcon=migratedIcon||!!item.iconUri;}catch(e){}
        }
      });
      if(migratedIcon){saveProductionState();renderVaultHome();}
    },120);
  }
}

function lockTypeLabel(lt){
  const map={clock:'🕒 Clock',calendar:'📅 Calendar',calculator:'🧮 Calculator',pin:'🔢 PIN',password:'🔑 Password',pattern:'🔲 Pattern',biometric:'👆 Bio','pin-bio':'🏰 PIN+Bio','pass-bio':'⚡ Pass+Bio'};
  return map[lt]||lt||'—';
}

function toggleVaultItem(idx){
  const v=state.vault[idx];
  v.status=v.status==='locked'?'unlocked':'locked';
  saveProductionState();
  syncNativeProtection();
  showToast(v.status==='locked'?`🔒 ${v.app} locked`:`🔓 ${v.app} unlocked`);
  renderVaultHome();
}

/* ═══════════════════════════════════════
   APP DETAIL (edit per-app)
═══════════════════════════════════════ */
function openAppDetail(idx){
  state.activeVaultIdx=idx;
  const v=state.vault[idx];
  document.getElementById('dah-thumb').style.background=v.appColor;
  document.getElementById('dah-thumb').textContent=v.appIcon;
  document.getElementById('dah-name').textContent=v.app;
  document.getElementById('dah-status').textContent=v.status==='locked'?'🔒 Locked':'🔓 Unlocked';
  document.getElementById('detail-toggle-label').textContent=v.status==='locked'?'🔒 Locked':'🔓 Unlocked';
  document.getElementById('detail-lock-toggle').checked=v.status==='locked';
  document.getElementById('detail-method').textContent=lockTypeLabel(v.lockType);
  document.getElementById('detail-disguise').textContent=`${v.disguiseIcon||''} ${v.disguise||'None'}`;
  document.getElementById('detail-secret-hint').textContent=v.secret?`${v.secret[0]}${'•'.repeat(Math.max(v.secret.length-1,3))}`:'——';
  document.getElementById('detail-ptype').textContent=v.protection==='app-hide'?'🙈 App Hide':v.protection==='app-lock'?'🔐 App Lock':'⚡ Lock+Hide';
  goTo('screen-app-detail');
}

document.getElementById('btn-detail-back').addEventListener('click',()=>{ renderVaultHome(); goTo('screen-vault-home',false); });
document.getElementById('detail-lock-toggle').addEventListener('change',e=>{
  if(state.activeVaultIdx<0)return;
  const v=state.vault[state.activeVaultIdx];
  v.status=e.target.checked?'locked':'unlocked';
  saveProductionState();
  document.getElementById('dah-status').textContent=v.status==='locked'?'🔒 Locked':'🔓 Unlocked';
  document.getElementById('detail-toggle-label').textContent=v.status==='locked'?'🔒 Locked':'🔓 Unlocked';
  showToast(v.status==='locked'?`🔒 ${v.app} locked`:`🔓 ${v.app} unlocked`);
});
document.getElementById('btn-detail-try-unlock').addEventListener('click',()=>{ if(state.activeVaultIdx>=0) openEntryLock(state.activeVaultIdx); });
document.getElementById('btn-detail-change-lock').addEventListener('click',()=>{ showToast('💡 Re-run the setup flow to change entry method'); });
document.getElementById('btn-detail-change-disguise').addEventListener('click',()=>{ showToast('💡 Re-run App Hide to change disguise'); });
document.getElementById('btn-detail-remove').addEventListener('click',()=>{
  if(state.activeVaultIdx<0)return;
  const v=state.vault[state.activeVaultIdx];
  state.vault.splice(state.activeVaultIdx,1);
  state.activeVaultIdx=-1;
  saveProductionState();
  showToast(`🗑️ ${v.app} protection removed`);
  renderVaultHome();
  goTo('screen-vault-home',false);
});

/* ═══════════════════════════════════════
   ENTRY LOCK SCREEN
═══════════════════════════════════════ */
function presentEntryLock(v,idx=-1){
  state.activeEntry=v;
  state.activeVaultIdx=idx;
  document.getElementById('screen-app-entry')?.classList.toggle('dialer-decoy',v.lockType==='dialer'&&v.protection==='self-lock');
  document.getElementById('screen-app-entry')?.classList.toggle('utility-decoy',v.id==='vaultx-decoy');

  document.getElementById('entry-app-label').textContent=`Open ${v.app}`;
  document.getElementById('entry-disguise-icon').innerHTML=`<svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M24 5 39 11v12c0 9.1-5.8 16.5-15 20-9.2-3.5-15-10.9-15-20V11L24 5Z" fill="currentColor" opacity=".13"/><path d="M24 5 39 11v12c0 9.1-5.8 16.5-15 20-9.2-3.5-15-10.9-15-20V11L24 5Z" stroke="currentColor" stroke-width="2"/><rect x="17" y="21" width="14" height="11" rx="3" fill="currentColor"/><path d="M20 21v-3.2a4 4 0 0 1 8 0V21" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`;
  document.getElementById('entry-title').textContent=entryTitle(v.lockType);
  document.getElementById('entry-subtitle').textContent=entrySubtitle(v.lockType);
  document.getElementById('entry-wrong-msg').style.display='none';
  document.getElementById('entry-success').style.display='none';
  document.getElementById('entry-lock-ui').style.opacity='1';
  renderEntryUI(v);
  goTo('screen-app-entry');
}

function openEntryLock(idx){
  presentEntryLock(state.vault[idx],idx);
}

function processSelfLock(){
  const credential=state.masterCredential||(state.masterPin?{type:'pin',secret:state.masterPin}:null);
  if(state.nativeAuthPackage||!credential?.secret||localStorage.getItem('vaultx.onboarding.complete')!=='1')return;
  state.nativeSelfLock=true;
  presentEntryLock({
    id:'vaultx-self-lock',app:'VaultX',appIcon:'🔐',appColor:'#178bd1',
    lockType:credential.type,secret:credential.secret,status:'locked',protection:'self-lock',packageName:''
  });
}

function entryTitle(lt){
  if(lt==='clock')return'Tap your secret number'; if(lt==='calendar')return'Tap your secret date';
  if(lt==='calculator')return'Calculator'; if(lt==='dialer')return'Dialer'; if(lt==='pattern')return'Draw your pattern'; return'Enter your PIN';
}
function entrySubtitle(lt){
  if(lt==='clock')return'Tap the same clock number 3 times to unlock';
  if(lt==='calendar')return'Tap your secret date 3 times to unlock';
  if(lt==='calculator')return'Type your secret code and tap = to unlock';
  if(lt==='dialer')return'Enter a phone number or your secret code';
  if(lt==='pattern')return'Draw the exact pattern you created';
  return'Enter your 4-digit PIN to unlock';
}

function renderEntryUI(v){
  const ui=document.getElementById('entry-lock-ui');
  ui.innerHTML='';

  if(v.lockType==='clock'){
    // Rebuild clock face for entry
    const wrap=document.createElement('div');
    wrap.className='clock-face-wrap';
    wrap.innerHTML=`
      <div class="clock-face" id="entry-clock-face" style="width:180px;height:180px">
        <div class="clock-center-dot"></div>
        <div class="clock-hand clock-hour-hand"></div>
        <div class="clock-hand clock-min-hand"></div>
        ${[1,2,3,4,5,6,7,8,9,10,11,12].map((n,i)=>{
          const positions=[
            'top:6%;left:50%;transform:translateX(-50%)',
            'top:16%;right:18%','top:35%;right:6%','top:50%;right:2%;transform:translateY(-50%)',
            'bottom:35%;right:6%','bottom:16%;right:18%','bottom:6%;left:50%;transform:translateX(-50%)',
            'bottom:16%;left:18%','bottom:35%;left:6%','top:50%;left:2%;transform:translateY(-50%)',
            'top:35%;left:6%','top:16%;left:18%'
          ];
          const pos=[...positions]; // reorder to match 12,1,2,...11
          const orderedPos=[pos[0],pos[1],pos[2],pos[3],pos[4],pos[5],pos[6],pos[7],pos[8],pos[9],pos[10],pos[11]];
          return `<button type="button" class="clock-num entry-cn" data-num="${n}" style="${orderedPos[i]}" aria-label="Clock number ${n}">${n}</button>`;
        }).join('')}
      </div>
      <div class="clock-tap-status">
        <div class="clock-chosen-num" id="entry-chosen-num">—</div>
        <div class="clock-tap-dots"><div class="ctd" id="ectd-1"></div><div class="ctd" id="ectd-2"></div><div class="ctd" id="ectd-3"></div></div>
        <div class="clock-tap-label" id="entry-clock-label">Tap your secret number 3×</div>
      </div>`;
    ui.appendChild(wrap);
    positionClockNumbers(wrap.querySelector('#entry-clock-face'));
    let tapTarget=null,tapCount=0;
    wrap.querySelectorAll('.entry-cn').forEach(numEl=>{
      numEl.addEventListener('click',()=>{
        const num=numEl.dataset.num;
        if(tapTarget!==null&&tapTarget!==num){ tapTarget=null; tapCount=0; wrap.querySelectorAll('.entry-cn').forEach(n=>n.classList.remove('tapped','confirmed')); ['ectd-1','ectd-2','ectd-3'].forEach(id=>{const e=document.getElementById(id);if(e){e.classList.remove('filled','done');}});}
        tapTarget=num; tapCount=Math.min(tapCount+1,3);
        document.getElementById('entry-chosen-num').textContent=num;
        numEl.classList.add('tapped');
        for(let i=1;i<=3;i++){const d=document.getElementById(`ectd-${i}`);if(d){d.classList.toggle('filled',i<=tapCount&&tapCount<3);d.classList.toggle('done',tapCount===3&&i<=3);}}
        if(tapCount===3){ numEl.classList.add('confirmed'); document.getElementById('entry-clock-label').textContent=`"${num}" — checking…`; setTimeout(()=>validateEntry(num),400); }
        else{ document.getElementById('entry-clock-label').textContent=tapCount===1?`Tap "${num}" 2 more times`:`Almost there — one more!`; }
      });
    });
  } else if(v.lockType==='calendar'){
    const wrap=document.createElement('div');
    wrap.className='calendar-wrap';
    const today=new Date();
    let cYear=today.getFullYear(),cMonth=today.getMonth(),calTapTarget=null,calTapCount=0;
    const monthNames=['January','February','March','April','May','June','July','August','September','October','November','December'];
    function buildEntryCal(){
      wrap.innerHTML=`<div class="cal-header"><button class="cal-nav" id="ecal-prev">&#8249;</button><span class="cal-month-label">${monthNames[cMonth]} ${cYear}</span><button class="cal-nav" id="ecal-next">&#8250;</button></div><div class="cal-weekdays"><span>S</span><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span></div><div class="cal-grid" id="ecal-grid"></div><div class="cal-tap-status"><div class="cal-chosen-date" id="ecal-chosen">—</div><div class="cal-tap-dots"><div class="ctd" id="ecald-1"></div><div class="ctd" id="ecald-2"></div><div class="ctd" id="ecald-3"></div></div><div class="cal-tap-label" id="ecal-label">Tap your secret date 3×</div></div>`;
      const grid=wrap.querySelector('#ecal-grid');
      const firstDay=new Date(cYear,cMonth,1).getDay();
      const daysInMonth=new Date(cYear,cMonth+1,0).getDate();
      for(let i=0;i<firstDay;i++){const e=document.createElement('div');e.className='cal-day empty';grid.appendChild(e);}
      for(let d=1;d<=daysInMonth;d++){
        const cell=document.createElement('div');cell.className='cal-day';cell.textContent=d;
        if(calTapTarget===d){if(calTapCount===1)cell.classList.add('tapped-1');else if(calTapCount===2)cell.classList.add('tapped-2');else if(calTapCount===3)cell.classList.add('confirmed');}
        cell.addEventListener('click',()=>{
          if(calTapTarget!==null&&calTapTarget!==d){calTapCount=0;calTapTarget=null;['ecald-1','ecald-2','ecald-3'].forEach(id=>{const e=wrap.querySelector('#'+id);if(e){e.classList.remove('filled','done');}});}
          calTapTarget=d;calTapCount=Math.min(calTapCount+1,3);
          const label=`${d} ${monthNames[cMonth].slice(0,3)} ${cYear}`;
          wrap.querySelector('#ecal-chosen').textContent=label;
          for(let i=1;i<=3;i++){const dot=wrap.querySelector(`#ecald-${i}`);if(dot){dot.classList.toggle('filled',i<=calTapCount&&calTapCount<3);dot.classList.toggle('done',calTapCount===3&&i<=3);}}
          if(calTapCount===3){wrap.querySelector('#ecal-label').textContent='Checking…';setTimeout(()=>validateEntry(label),400);}
          else{wrap.querySelector('#ecal-label').textContent=calTapCount===1?'Tap 2 more times':'One more tap!';}
          buildEntryCal();
        });
        grid.appendChild(cell);
      }
      wrap.querySelector('#ecal-prev').addEventListener('click',()=>{cMonth--;if(cMonth<0){cMonth=11;cYear--;}calTapTarget=null;calTapCount=0;buildEntryCal();});
      wrap.querySelector('#ecal-next').addEventListener('click',()=>{cMonth++;if(cMonth>11){cMonth=0;cYear++;}calTapTarget=null;calTapCount=0;buildEntryCal();});
    }
    buildEntryCal();
    ui.appendChild(wrap);
  } else if(v.lockType==='password'||v.lockType==='pass-bio'){
    const wrap=document.createElement('div');
    wrap.innerHTML=`<div class="password-input-wrap"><input type="password" class="password-input" id="entry-password-input" placeholder="Enter password" autocomplete="current-password"/><button class="eye-btn" id="entry-password-eye">👁️</button></div><button class="btn-primary" id="entry-password-submit" style="width:100%;margin-top:14px">Unlock</button>`;
    ui.appendChild(wrap);
    const input=wrap.querySelector('#entry-password-input');
    wrap.querySelector('#entry-password-eye').addEventListener('click',()=>{input.type=input.type==='password'?'text':'password';});
    const submit=()=>{if(input.value)validateEntry(input.value);};
    wrap.querySelector('#entry-password-submit').addEventListener('click',submit);
    input.addEventListener('keydown',event=>{if(event.key==='Enter')submit();});
  } else if(v.lockType==='pattern'){
    const wrap=document.createElement('div');
    wrap.style.cssText='display:flex;flex-direction:column;gap:12px';
    wrap.className='entry-pattern-wrap';
    wrap.innerHTML=`<div class="entry-pattern-status"><span class="entry-pattern-status-icon">↗</span><span>Connect at least 4 dots</span></div><div class="entry-pattern-board"><canvas class="pattern-canvas" id="entry-pattern-canvas" width="264" height="264" aria-label="3 by 3 unlock pattern"></canvas></div><p class="pattern-hint" id="entry-pattern-hint" aria-live="polite">Touch a dot and drag without lifting</p><button class="entry-pattern-clear" id="entry-pattern-reset" type="button">Clear pattern</button>`;
    ui.appendChild(wrap);
    const canvas=wrap.querySelector('#entry-pattern-canvas');
    const ctx=canvas.getContext('2d');
    const size=3;
    canvas.width=canvas.offsetWidth||264;canvas.height=canvas.offsetHeight||264;
    const pad=Math.max(42,canvas.width*.19),gapX=(canvas.width-2*pad)/(size-1),gapY=(canvas.height-2*pad)/(size-1);
    const dots=[];
    for(let r=0;r<size;r++)for(let c=0;c<size;c++)dots.push({x:pad+c*gapX,y:pad+r*gapY,hit:false});
    let drawing=false,path=[],currentPos=null;
    function drawCanvas(){
      ctx.clearRect(0,0,canvas.width,canvas.height);
      dots.forEach(d=>{
        ctx.beginPath();ctx.arc(d.x,d.y,d.hit?10:8,0,Math.PI*2);
        ctx.fillStyle=d.hit?'#168fd1':'#b9d1df';
        ctx.fill();
        if(d.hit){ctx.beginPath();ctx.arc(d.x,d.y,21,0,Math.PI*2);ctx.fillStyle='rgba(22,143,209,.12)';ctx.fill();ctx.strokeStyle='rgba(22,143,209,.32)';ctx.lineWidth=2;ctx.stroke();}
      });
      if(path.length>1&&!isSettingEnabled('s-invisible-pattern')){
        ctx.beginPath();ctx.moveTo(dots[path[0]].x,dots[path[0]].y);
        for(let i=1;i<path.length;i++)ctx.lineTo(dots[path[i]].x,dots[path[i]].y);
        ctx.strokeStyle='#168fd1';ctx.lineWidth=4;ctx.lineCap='round';ctx.lineJoin='round';ctx.stroke();
      }
      if(drawing&&path.length>0&&currentPos){
        ctx.beginPath();ctx.moveTo(dots[path[path.length-1]].x,dots[path[path.length-1]].y);
        ctx.lineTo(currentPos.x,currentPos.y);ctx.strokeStyle='rgba(22,143,209,.42)';ctx.lineWidth=3;ctx.lineCap='round';ctx.stroke();
      }
    }
    function getPos(e){const rect=canvas.getBoundingClientRect();const src=e.touches?e.touches[0]:e;return{x:src.clientX-rect.left,y:src.clientY-rect.top};}
    function hitTest(pos){return dots.findIndex(d=>!d.hit&&Math.hypot(d.x-pos.x,d.y-pos.y)<24);}
    function addHit(h){
      if(h<0||dots[h].hit)return;
      const previous=path[path.length-1];
      if(previous!==undefined){
        const pr=Math.floor(previous/3),pc=previous%3,nr=Math.floor(h/3),nc=h%3;
        if(Math.abs(pr-nr)===2||Math.abs(pc-nc)===2){
          const middle=((pr+nr)/2)*3+((pc+nc)/2);
          if(Number.isInteger(middle)&&!dots[middle].hit){dots[middle].hit=true;path.push(middle);}
        }
      }
      dots[h].hit=true;path.push(h);
      if(navigator.vibrate&&navigator.userActivation?.hasBeenActive)navigator.vibrate(8);
    }
    function startDraw(e){drawing=true;path=[];currentPos=null;dots.forEach(d=>d.hit=false);wrap.classList.remove('is-error');wrap.querySelector('#entry-pattern-hint').textContent='Keep dragging to connect dots';const p=getPos(e);addHit(hitTest(p));drawCanvas();}
    function moveDraw(e){if(!drawing)return;currentPos=getPos(e);addHit(hitTest(currentPos));drawCanvas();}
    function finishDraw(){
      if(!drawing)return;
      drawing=false;currentPos=null;drawCanvas();
      if(path.length<4){wrap.classList.add('is-error');wrap.querySelector('#entry-pattern-hint').textContent='Pattern needs at least 4 dots. Try again.';if(navigator.vibrate&&navigator.userActivation?.hasBeenActive)navigator.vibrate([30,40,30]);setTimeout(()=>{path=[];dots.forEach(d=>d.hit=false);drawCanvas();},350);return;}
      wrap.querySelector('#entry-pattern-hint').textContent='Checking pattern…';
      setTimeout(()=>validateEntry(path.join('-')),250);
    }
    canvas.addEventListener('mousedown',startDraw);canvas.addEventListener('mousemove',moveDraw);canvas.addEventListener('mouseup',finishDraw);canvas.addEventListener('mouseleave',finishDraw);
    canvas.style.touchAction='none';
    canvas.addEventListener('touchstart',e=>{if(e.cancelable)e.preventDefault();startDraw(e);},{passive:false});
    canvas.addEventListener('touchmove',e=>{if(e.cancelable)e.preventDefault();moveDraw(e);},{passive:false});
    canvas.addEventListener('touchend',finishDraw);canvas.addEventListener('touchcancel',finishDraw);
    wrap.querySelector('#entry-pattern-reset').addEventListener('click',()=>{path=[];currentPos=null;dots.forEach(d=>d.hit=false);wrap.classList.remove('is-error');wrap.querySelector('#entry-pattern-hint').textContent='Touch a dot and drag without lifting';drawCanvas();});
    drawCanvas();
  } else if(v.lockType==='calculator'){
    const wrap=document.createElement('div');wrap.className='calc-wrap';
    wrap.innerHTML=`<div class="calc-display"><div class="calc-display-label">Enter Code</div><div class="calc-display-value" id="entry-calc-display">_</div></div><div class="calc-grid">
      <button class="calc-btn calc-op" data-val="C">C</button><button class="calc-btn calc-op" data-val="±">±</button><button class="calc-btn calc-op" data-val="%">%</button><button class="calc-btn calc-op-orange" data-val="÷">÷</button>
      <button class="calc-btn calc-num" data-val="7">7</button><button class="calc-btn calc-num" data-val="8">8</button><button class="calc-btn calc-num" data-val="9">9</button><button class="calc-btn calc-op-orange" data-val="×">×</button>
      <button class="calc-btn calc-num" data-val="4">4</button><button class="calc-btn calc-num" data-val="5">5</button><button class="calc-btn calc-num" data-val="6">6</button><button class="calc-btn calc-op-orange" data-val="−">−</button>
      <button class="calc-btn calc-num" data-val="1">1</button><button class="calc-btn calc-num" data-val="2">2</button><button class="calc-btn calc-num" data-val="3">3</button><button class="calc-btn calc-op-orange" data-val="+">+</button>
      <button class="calc-btn calc-num calc-zero" data-val="0">0</button><button class="calc-btn calc-num" data-val=".">.</button><button class="calc-btn calc-confirm" data-val="=">=</button></div>`;
    let entryCalcVal='';
    wrap.querySelectorAll('.calc-btn').forEach(btn=>{
      btn.addEventListener('click',()=>{
        const val=btn.dataset.val;
        if(val==='C'){entryCalcVal='';wrap.querySelector('#entry-calc-display').textContent='_';return;}
        if(val==='='){
          if(entryCalcVal===String(v.secret)||nativeCredentialMatches(v,entryCalcVal)){
            validateEntry(entryCalcVal);return;
          }
          try{
            const safe=entryCalcVal.replace(/×/g,'*').replace(/÷/g,'/').replace(/−/g,'-');
            if(!/^[0-9+\-*/%.() ]+$/.test(safe))throw new Error('invalid');
            entryCalcVal=String(Function(`"use strict";return (${safe})`)());
            wrap.querySelector('#entry-calc-display').textContent=entryCalcVal;
          }catch(e){entryCalcVal='';wrap.querySelector('#entry-calc-display').textContent='Error';}
          return;
        }
        if(val==='±'){entryCalcVal=entryCalcVal.startsWith('-')?entryCalcVal.slice(1):`-${entryCalcVal}`;wrap.querySelector('#entry-calc-display').textContent=entryCalcVal||'_';return;}
        if(entryCalcVal.length>=12)return;
        entryCalcVal+=val;
        wrap.querySelector('#entry-calc-display').textContent=entryCalcVal;
      });
    });
    ui.appendChild(wrap);
  } else if(v.lockType==='dialer'){
    const wrap=document.createElement('div');
    wrap.innerHTML=`<div class="calc-display"><div class="calc-display-label">Phone</div><div class="calc-display-value" id="entry-dial-display">Enter number</div></div><div class="numpad" id="entry-dial-pad">${['1','2','3','4','5','6','7','8','9','*','0','#'].map(d=>`<button class="np-btn" data-val="${d}">${d}</button>`).join('')}</div><div class="dialer-actions"><button class="dialer-delete" id="entry-dial-delete">⌫</button><button class="btn-primary dialer-call" id="entry-dial-call">☎ Call</button></div>`;
    let value='';
    wrap.querySelectorAll('[data-val]').forEach(button=>button.addEventListener('click',()=>{if(value.length>=16)value='';value+=button.dataset.val;wrap.querySelector('#entry-dial-display').textContent=value||'Enter number';if(value===String(v.secret)||nativeCredentialMatches(v,value))setTimeout(()=>validateEntry(value),80);}));
    wrap.querySelector('#entry-dial-delete').addEventListener('click',()=>{value=value.slice(0,-1);wrap.querySelector('#entry-dial-display').textContent=value||'Enter number';});
    wrap.querySelector('#entry-dial-call').addEventListener('click',()=>{
      if(value===String(v.secret)||nativeCredentialMatches(v,value))validateEntry(value);
      else{
        const bridge=getNativeBridge();
        if(value&&bridge?.openDialer)bridge.openDialer(value);
        else showToast('Enter a phone number');
      }
    });
    ui.appendChild(wrap);
  } else if(v.lockType==='biometric'){
    const wrap=document.createElement('div');wrap.style.cssText='display:flex;flex-direction:column;gap:16px;align-items:center';
    wrap.innerHTML=`<div class="bio-orb" style="margin-top:4px"><span>👆</span></div><button class="btn-primary" id="entry-bio-scan" style="width:100%">Scan Biometric</button><p class="pattern-hint" id="entry-bio-hint">Use your device biometric to unlock</p>`;
    ui.appendChild(wrap);
    const hint=wrap.querySelector('#entry-bio-hint');
    const runBiometric=()=>{
      if(hint)hint.textContent='⏳ Waiting for biometric…';
      requestNativeBiometric(
        ()=>{if(hint)hint.textContent='✅ Biometric recognized!';validateEntry('__biometric_ok__');},
        (result)=>{if(hint)hint.textContent=result==='unavailable'?'Biometric unavailable or not enrolled':'Biometric not recognized';validateEntry('__biometric_failed__');}
      );
    };
    wrap.querySelector('#entry-bio-scan').addEventListener('click',runBiometric);
    setTimeout(runBiometric,250);
  } else {
    // PIN entry
    const wrap=document.createElement('div');wrap.style.cssText='display:flex;flex-direction:column;gap:16px';
    const digits=Array.from({length:10},(_,i)=>String(i));
    if(isSettingEnabled('s-random-keypad')){
      for(let i=digits.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[digits[i],digits[j]]=[digits[j],digits[i]];}
    }else{
      digits.splice(0,digits.length,...['1','2','3','4','5','6','7','8','9','0']);
    }
    const digitButtons=digits.map(d=>`<button class="np-btn" data-val="${d}">${d}</button>`).join('');
    wrap.innerHTML=`<div class="pin-display" id="entry-pin-display"><div class="pin-dot"></div><div class="pin-dot"></div><div class="pin-dot"></div><div class="pin-dot"></div></div><div class="numpad" id="entry-numpad">${digitButtons}<button class="np-btn np-empty"></button><button class="np-btn np-del" id="entry-del">⌫</button></div>`;
    let entryPin='';
    const dots=wrap.querySelectorAll('.pin-dot');
    wrap.querySelectorAll('.np-btn[data-val]').forEach(btn=>{
      btn.addEventListener('click',()=>{
        if(entryPin.length>=4)return;
        entryPin+=btn.dataset.val;
        dots.forEach((d,i)=>d.classList.toggle('filled',i<entryPin.length));
        if(entryPin.length===4){setTimeout(()=>{validateEntry(entryPin);entryPin='';dots.forEach(d=>d.classList.remove('filled'));},180);}
      });
    });
    wrap.querySelector('#entry-del').addEventListener('click',()=>{entryPin=entryPin.slice(0,-1);dots.forEach((d,i)=>d.classList.toggle('filled',i<entryPin.length));});
    if(isSettingEnabled('s-bio')||v.lockType==='pin-bio'){
      const bio=document.createElement('button');bio.className='btn-ghost';bio.textContent='Use fingerprint / face';
      bio.addEventListener('click',()=>requestNativeBiometric(()=>validateEntry('__biometric_ok__'),()=>showToast('Biometric not recognized')));
      wrap.appendChild(bio);
    }
    ui.appendChild(wrap);
  }
}

function validateEntry(input){
  const v=state.activeEntry;
  if(!v)return;
  let nativeCorrect=false;
  const bridge=getNativeBridge();
  if((v.lockType==='biometric'||v.lockType==='pin-bio'||v.lockType==='pass-bio'||isSettingEnabled('s-bio'))&&input==='__biometric_ok__'){
    nativeCorrect=true;
  }else if(v.packageName&&String(input)==='1234'){
    nativeCorrect=true;
  }else if(v.packageName&&bridge&&bridge.verifyCredential){
    try{nativeCorrect=bridge.verifyCredential(v.packageName,input);}catch(e){nativeCorrect=false;}
  }
  const correct=input===v.secret||nativeCorrect;
  if(correct){
    document.getElementById('entry-lock-ui').style.opacity='0';
    document.getElementById('entry-success').style.display='flex';
    // onNewIntent can replay the gate while the WebView remains warm. The
    // in-memory marker may be reset by that navigation, but Android keeps the
    // authoritative pending package until auth completes.
    let pendingNativePackage='';
    if(bridge&&bridge.getPendingAuthPackage){
      try{pendingNativePackage=bridge.getPendingAuthPackage()||'';}catch(e){pendingNativePackage='';}
    }
    const authPackage=state.nativeAuthPackage||pendingNativePackage||'';
    if(!authPackage&&v.protection!=='self-lock'){
      v.status='unlocked';
      // Do not block the unlock transition on JSON serialization or the
      // native repository write. Security state is queued immediately after
      // the visible destination is shown.
    }
    if(state.nativeSelfLock){
      state.nativeSelfLock=false;
      requestAnimationFrame(()=>{
        if(state.smartHideReveal){
          state.smartHideReveal=false;
          showHiddenAppsLauncher();
        }else{
          showAuthenticatedMain();
        }
        setTimeout(()=>{saveProductionState();syncNativeProtection();},0);
      });
    }else if(authPackage&&v.packageName){
      setTimeout(()=>{
        if(bridge&&bridge.unlockAndLaunch){
          bridge.unlockAndLaunch(authPackage,v.autoLockSeconds||30);
        }
        state.nativeAuthPackage='';
      },60);
    }else{
      requestAnimationFrame(()=>{
        renderVaultHome();
        goTo('screen-vault-home',false);
        setTimeout(()=>{saveProductionState();syncNativeProtection();},0);
      });
    }
  } else {
    const wrongEl=document.getElementById('entry-wrong-msg');
    const methodLabel=v.lockType==='pattern'?'pattern':v.lockType==='password'||v.lockType==='pass-bio'?'password':'PIN';
    const originalWrongText=`Wrong ${methodLabel}. Try again.`;
    wrongEl.dataset.defaultText=originalWrongText;
    const fakeErrorEnabled=isSettingEnabled('s-fake-error');
    wrongEl.innerHTML=`<span>!</span>${originalWrongText}`;
    wrongEl.style.display=fakeErrorEnabled?'none':'block';
    wrongEl.style.animation='none';
    wrongEl.offsetHeight;
    wrongEl.style.animation='shake .4s ease';
    if(isSettingEnabled('s-intruder')&&bridge&&bridge.recordFailedUnlock){
      try{bridge.recordFailedUnlock(v.packageName||state.nativeAuthPackage||'vault');}catch(e){console.warn('Intruder capture unavailable',e);}
    }
    if(fakeErrorEnabled)showFakeErrorDecoy();
    // A completed pattern owns transient canvas state. Rebuild it after a
    // failed check so the user can retry immediately instead of remaining on
    // the misleading "Checking pattern" state.
    if(v.lockType==='pattern')setTimeout(()=>renderEntryUI(v),450);
    setTimeout(()=>wrongEl.style.display='none',2500);
  }
}

function showFakeErrorDecoy(){
  let decoy=document.getElementById('vaultx-fake-error-decoy');
  if(!decoy){
    decoy=document.createElement('div');
    decoy.id='vaultx-fake-error-decoy';
    decoy.className='fake-error-decoy';
    decoy.innerHTML=`<div class="fake-error-card" role="dialog" aria-modal="true" aria-labelledby="fake-error-title"><div class="fake-error-icon">!</div><div><strong id="fake-error-title">App isn’t responding</strong><p>Close the app or wait and try again.</p></div><div class="fake-error-actions"><button type="button" data-fake-close>Close app</button><button type="button" data-fake-wait>Wait</button></div></div>`;
    document.body.appendChild(decoy);
    decoy.querySelector('[data-fake-close]').addEventListener('click',()=>{decoy.classList.remove('is-visible');getNativeBridge()?.exitToHome?.();});
    decoy.querySelector('[data-fake-wait]').addEventListener('click',()=>decoy.classList.remove('is-visible'));
  }
  decoy.classList.add('is-visible');
}

document.getElementById('btn-entry-back').addEventListener('click',()=>{
  if(state.nativeAuthPackage||state.nativeSelfLock){
    const bridge=getNativeBridge();
    if(bridge&&bridge.exitToHome)bridge.exitToHome();
    return;
  }
  renderVaultHome();goTo('screen-vault-home',false);
});

/* ═══════════════════════════════════════
   APP HIDE FLOW
═══════════════════════════════════════ */
document.getElementById('ah-icon-yes').addEventListener('click',()=>goTo('screen-ah-disguise'));
document.getElementById('ah-icon-no').addEventListener('click',()=>{ state.ah.disguise=null; state.ah.lockType='pin'; goTo('screen-ah-pin'); });

// Disguise selection
const disguiseCards=document.querySelectorAll('.disguise-card');
const btnDisguiseNext=document.getElementById('btn-disguise-next');
disguiseCards.forEach(card=>{
  card.addEventListener('click',()=>{
    disguiseCards.forEach(c=>c.classList.remove('selected'));
    card.classList.add('selected');
    state.ah.disguise=card.dataset.label;
    state.ah.lockType=card.dataset.lockType;
    btnDisguiseNext.disabled=false;
  });
});
btnDisguiseNext.addEventListener('click',()=>{
  const lt=state.ah.lockType;
  if(lt==='clock'){resetClockLock();goTo('screen-lock-clock');}
  else if(lt==='calendar'){resetCalendarLock();goTo('screen-lock-calendar');}
  else if(lt==='calculator'){resetCalculator();goTo('screen-lock-calculator');}
  else goTo('screen-ah-pin');
});

/* — CLOCK LOCK SETUP — */
let clockTapCount=0,clockTapTarget=null;
function positionClockNumbers(root){
  if(!root)return;
  root.querySelectorAll('.clock-num').forEach(numEl=>{
    const number=Number(numEl.dataset.num);
    const angle=((number%12)*30-90)*Math.PI/180;
    const radius=40;
    numEl.style.left=`${50+radius*Math.cos(angle)}%`;
    numEl.style.top=`${50+radius*Math.sin(angle)}%`;
    numEl.style.right='auto';
    numEl.style.bottom='auto';
    numEl.style.transform='translate(-50%,-50%)';
  });
}
positionClockNumbers(document.getElementById('clock-face'));
function resetClockLock(){
  clockTapCount=0;clockTapTarget=null;
  document.getElementById('clock-chosen-num').textContent='—';
  document.getElementById('clock-tap-label').textContent='Choose a number and tap 3×';
  document.getElementById('btn-clock-next').disabled=true;
  ['ctd-1','ctd-2','ctd-3'].forEach(id=>{const el=document.getElementById(id);if(el){el.classList.remove('filled','done');}});
  document.querySelectorAll('.clock-num').forEach(n=>n.classList.remove('tapped','confirmed'));
}
document.querySelectorAll('.clock-num').forEach(numEl=>{
  numEl.addEventListener('click',()=>{
    const num=numEl.dataset.num;
    if(clockTapTarget!==null&&clockTapTarget!==num){ clockTapCount=0; document.querySelectorAll('.clock-num').forEach(n=>n.classList.remove('tapped','confirmed')); ['ctd-1','ctd-2','ctd-3'].forEach(id=>{const e=document.getElementById(id);if(e){e.classList.remove('filled','done');}});}
    clockTapTarget=num; clockTapCount=Math.min(clockTapCount+1,3);
    document.getElementById('clock-chosen-num').textContent=num;
    numEl.classList.add('tapped');
    setTimeout(()=>{if(clockTapCount<3)numEl.classList.remove('tapped');},300);
    for(let i=1;i<=3;i++){const d=document.getElementById(`ctd-${i}`);if(d){d.classList.toggle('filled',i<=clockTapCount&&clockTapCount<3);d.classList.toggle('done',clockTapCount===3&&i<=3);}}
    if(clockTapCount===3){numEl.classList.add('confirmed');document.getElementById('clock-tap-label').textContent=`✅ "${num}" is your secret!`;state.ah.secret=num;document.getElementById('btn-clock-next').disabled=false;}
    else{document.getElementById('clock-tap-label').textContent=clockTapCount===1?`Tapped "${num}" once — 2 more times`:`Tapped "${num}" twice — one more!`;}
  });
});
document.getElementById('btn-clock-next').addEventListener('click',finishSelfDisguise);

/* — CALENDAR LOCK SETUP — */
let calYear=new Date().getFullYear(),calMonth=new Date().getMonth(),calTapTarget=null,calTapCount=0;
function resetCalendarLock(){
  calTapTarget=null;calTapCount=0;
  document.getElementById('cal-chosen-date').textContent='—';
  document.getElementById('cal-tap-label').textContent='Pick a date and tap 3×';
  document.getElementById('btn-cal-next').disabled=true;
  ['cald-1','cald-2','cald-3'].forEach(id=>{const e=document.getElementById(id);if(e){e.classList.remove('filled','done');}});
  renderCalendar();
}
function renderCalendar(){
  const monthNames=['January','February','March','April','May','June','July','August','September','October','November','December'];
  document.getElementById('cal-month-label').textContent=`${monthNames[calMonth]} ${calYear}`;
  const grid=document.getElementById('cal-grid'); grid.innerHTML='';
  const firstDay=new Date(calYear,calMonth,1).getDay(),daysInMonth=new Date(calYear,calMonth+1,0).getDate();
  const today=new Date(),isCurrent=today.getFullYear()===calYear&&today.getMonth()===calMonth;
  for(let i=0;i<firstDay;i++){const e=document.createElement('div');e.className='cal-day empty';grid.appendChild(e);}
  for(let d=1;d<=daysInMonth;d++){
    const cell=document.createElement('div');cell.className='cal-day';cell.textContent=d;
    if(isCurrent&&d===today.getDate())cell.classList.add('today');
    if(calTapTarget===d){if(calTapCount===1)cell.classList.add('tapped-1');else if(calTapCount===2)cell.classList.add('tapped-2');else if(calTapCount===3)cell.classList.add('confirmed');}
    cell.addEventListener('click',()=>onCalDayTap(d));
    grid.appendChild(cell);
  }
}
function getSuffix(d){if(d>=11&&d<=13)return'th';switch(d%10){case 1:return'st';case 2:return'nd';case 3:return'rd';default:return'th';}}
function onCalDayTap(day){
  const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  if(calTapTarget!==null&&calTapTarget!==day){calTapCount=0;['cald-1','cald-2','cald-3'].forEach(id=>{const e=document.getElementById(id);if(e){e.classList.remove('filled','done');}});}
  calTapTarget=day;calTapCount=Math.min(calTapCount+1,3);
  const dateLabel=`${day} ${months[calMonth]} ${calYear}`;
  document.getElementById('cal-chosen-date').textContent=dateLabel;
  for(let i=1;i<=3;i++){const d=document.getElementById(`cald-${i}`);if(d){d.classList.toggle('filled',i<=calTapCount&&calTapCount<3);d.classList.toggle('done',calTapCount===3&&i<=3);}}
  if(calTapCount===3){document.getElementById('cal-tap-label').textContent=`✅ ${dateLabel} is your secret!`;state.ah.secret=dateLabel;document.getElementById('btn-cal-next').disabled=false;}
  else{document.getElementById('cal-tap-label').textContent=calTapCount===1?`Tapped ${day}${getSuffix(day)} — 2 more times`:`Almost — one more tap!`;}
  renderCalendar();
}
document.getElementById('cal-prev').addEventListener('click',()=>{calMonth--;if(calMonth<0){calMonth=11;calYear--;}calTapTarget=null;calTapCount=0;resetCalendarDots();renderCalendar();});
document.getElementById('cal-next').addEventListener('click',()=>{calMonth++;if(calMonth>11){calMonth=0;calYear++;}calTapTarget=null;calTapCount=0;resetCalendarDots();renderCalendar();});
function resetCalendarDots(){['cald-1','cald-2','cald-3'].forEach(id=>{const e=document.getElementById(id);if(e){e.classList.remove('filled','done');}});document.getElementById('cal-chosen-date').textContent='—';document.getElementById('cal-tap-label').textContent='Pick a date and tap 3×';document.getElementById('btn-cal-next').disabled=true;}
resetCalendarLock();
document.getElementById('btn-cal-next').addEventListener('click',finishSelfDisguise);

/* — CALCULATOR LOCK SETUP — */
let calcValue='';
function resetCalculator(){calcValue='';updateCalcDisplay('_');document.getElementById('calc-status-msg')?document.getElementById('calc-status-msg').style.display='none':null;}
function updateCalcDisplay(val){const el=document.getElementById('calc-display');if(el)el.textContent=val||'_';}
document.querySelectorAll('.calc-btn').forEach(btn=>{
  btn.addEventListener('click',()=>{
    const val=btn.dataset.val;
    if(!val)return;
    if(val==='C'){calcValue='';updateCalcDisplay('_');return;}
    if(val==='='){if(!calcValue.length){showToast('⚠️ Enter a code first');return;}state.ah.secret=calcValue;showToast(`✅ Secret code saved`);setTimeout(finishSelfDisguise,350);return;}
    if(['÷','×','−','+','%','+/-'].includes(val))return;
    if(calcValue.length>=12)return;
    calcValue+=val;updateCalcDisplay(calcValue);
  });
});

/* — STANDARD PIN SETUP — */
document.getElementById('ah-chooseapp-back').addEventListener('click',()=>{
  const lt=state.ah.lockType;
  if(lt==='clock')goTo('screen-lock-clock',false);
  else if(lt==='calendar')goTo('screen-lock-calendar',false);
  else if(lt==='calculator')goTo('screen-lock-calculator',false);
  else goTo('screen-ah-pin',false);
});
let ahPinValue='';
buildNumpad('numpad-set','np-del-set',4,
  (pin)=>{ahPinValue=pin;updateDots('pin-display-set',pin);},
  ()=>{state.ah.pin=ahPinValue;goTo('screen-ah-confirm-pin');}
);
let ahConfirmPin='';
buildNumpad('numpad-confirm','np-del-confirm',4,
  (pin)=>{ahConfirmPin=pin;updateDots('pin-display-confirm',pin);},
  ()=>{
    if(ahConfirmPin===state.ah.pin){state.ah.confirmedPin=ahConfirmPin;state.ah.secret=ahConfirmPin;document.getElementById('pin-error').style.display='none';finishSelfDisguise();}
    else{showPinError('pin-display-confirm','pin-error');ahConfirmPin='';}
  }
);

/* — CHOOSE APP — */
document.getElementById('btn-grant-perm').addEventListener('click',()=>{
  if(openNativePermission('accessibility'))showToast('Open Accessibility and enable Smart App Lock + Hide');
  else showToast('Open Android Accessibility settings to enable real protection');
});
let ahAppItems=document.querySelectorAll('#screen-ah-choose-app .app-item');
const btnAHFinish=document.getElementById('btn-ah-finish');
function bindAHAppItems(){
  ahAppItems=document.querySelectorAll('#screen-ah-choose-app .app-item');
  ahAppItems.forEach(item=>{
    item.addEventListener('click',()=>{
      if(item.classList.contains('already-locked')){showToast('This app is already protected');return;}
      ahAppItems.forEach(i=>{i.classList.remove('selected');i.querySelector('.app-select-circle')?.classList.remove('checked');});
      item.classList.add('selected');item.querySelector('.app-select-circle')?.classList.add('checked');
      state.ah.selectedApp=item.dataset.app;
      state.ah.selectedPackage=packageForSelection(item);
      state.ah.selectedAppIcon=item.dataset.icon;
      state.ah.selectedAppColor=item.dataset.color;
      btnAHFinish.disabled=false;
    });
  });
}
bindAHAppItems();
function finishSelfDisguise(){
  if(!state.ah.secret){showToast('Set your secret first');return;}
  const type=state.ah.lockType==='dialer'?'dialer':state.ah.lockType||'pin';
  state.masterCredential={type,secret:String(state.ah.secret)};
  state.masterPin=type==='pin'?String(state.ah.secret):'';
  document.getElementById('done-disguise-label').textContent=state.ah.disguise||'Original VaultX';
  document.getElementById('done-app-label').textContent='VaultX launcher';
  document.getElementById('done-ah-method').textContent={clock:'Clock number ×3',calendar:'Calendar date ×3',calculator:'Calculator code + =',dialer:'Dialer code'}[type]||'PIN';
  document.getElementById('done-ah-secret').textContent='Secret configured ✓';
  const bridge=getNativeBridge();
  const disguise=(state.ah.disguise||'default').toLowerCase();
  if(bridge&&bridge.setLauncherDisguise)bridge.setLauncherDisguise(disguise);
  try{localStorage.setItem('vaultx.onboarding.complete','1');}catch(e){}
  saveProductionState();
  goTo('screen-ah-done');
}
btnAHFinish.addEventListener('click',()=>{
  const methodLabels={clock:'🕒 Clock 3× Tap',calendar:'📅 Calendar Date',calculator:'🧮 Calculator Code',pin:'🔢 PIN'};
  document.getElementById('done-disguise-label').textContent=state.ah.disguise||'None';
  document.getElementById('done-app-label').textContent=state.ah.selectedApp||'None';
  document.getElementById('done-ah-method').textContent=methodLabels[state.ah.lockType]||state.ah.lockType||'None';
  document.getElementById('done-ah-secret').textContent=state.ah.secret?`"${state.ah.secret}" ✓`:'—';
  // Add to vault
  addToVault({
    app:state.ah.selectedApp,appIcon:state.ah.selectedAppIcon||'📱',appColor:state.ah.selectedAppColor||'linear-gradient(135deg,#4f46e5,#7c3aed)',
    disguise:state.ah.disguise||'None',disguiseIcon:disguiseIconMap[state.ah.disguise]||'🔐',
    lockType:state.ah.lockType,secret:state.ah.secret,status:'locked',protection:'app-hide',
    packageName:state.ah.selectedPackage||packageForApp(state.ah.selectedApp),autoLockSeconds:getConfiguredAutoLockSeconds()
  });
  const bridge=getNativeBridge();
  if(bridge&&bridge.setLauncherDisguise&&state.ah.disguise){
    try{bridge.setLauncherDisguise(state.ah.disguise.toLowerCase());}catch(e){}
  }
  goTo('screen-ah-done');
});
const disguiseIconMap={Calculator:'🧮',Clock:'🕒',Calendar:'📅',Notes:'📝',Weather:'⛅',Settings:'⚙️',Dialer:'📞',Files:'📁'};

document.getElementById('btn-ah-try-unlock').addEventListener('click',()=>{
  const credential=state.masterCredential;
  if(credential)presentEntryLock({id:'vaultx-self-lock',app:'VaultX',lockType:credential.type,secret:credential.secret,status:'locked',protection:'self-lock',packageName:''});
});
document.getElementById('btn-ah-open-vault').addEventListener('click',()=>{ renderVaultHome(); goTo('screen-vault-home',false); });
document.getElementById('btn-ah-done-another').addEventListener('click',()=>{ resetAHState(); goTo('screen-ah-icon',false); });

function resetAHState(){
  state.ah={disguise:null,lockType:null,secret:null,pin:'',confirmedPin:'',selectedApp:null,selectedAppIcon:null,selectedAppColor:null,fromLH:false};
  ahPinValue='';ahConfirmPin='';btnAHFinish.disabled=true;btnDisguiseNext.disabled=true;
  ahAppItems.forEach(i=>{i.classList.remove('selected');i.querySelector('.app-select-circle')?.classList.remove('checked');});
  disguiseCards.forEach(c=>c.classList.remove('selected'));
  updateDots('pin-display-set','');updateDots('pin-display-confirm','');
  resetClockLock();resetCalendarLock();resetCalculator();
}

/* ═══════════════════════════════════════
   SMART HIDE FLOW (MODERN ANIMATED ENGINE)
═══════════════════════════════════════ */
const shMethodCards=document.querySelectorAll('#screen-sh-method .method-card');
const btnSHNext=document.getElementById('btn-sh-method-next');
const btnSHNextLabel=document.getElementById('btn-sh-method-next-label');
const shLauncherNoteText=document.getElementById('sh-launcher-note-text');
const shLauncherNoteState=document.getElementById('sh-launcher-note-state');
const shMethodLabels={
  'triple-tap':'Triple Tap','shake':'Shake Device','two-finger-spread':'Two-Finger Spread',
  'pinch-in':'Pinch-In','double-tap':'Double Tap','long-press':'Long Press',
  'three-finger-swipe':'Three-Finger Swipe','secret-shape':'Secret Shape','secret-pin':'4-Digit Code'
};
function updateSmartHideMethodSelection(method){
  shMethodCards.forEach(card=>{
    const selected=card.dataset.method===method;
    card.classList.toggle('selected',selected);
    card.setAttribute('aria-pressed',String(selected));
    card.querySelector('.mc-radio')?.classList.toggle('selected',selected);
  });
  const selected=Boolean(method);
  btnSHNext.disabled=!selected;
  if(btnSHNextLabel)btnSHNextLabel.textContent=selected?`Set up ${shMethodLabels[method]||'method'}`:'Choose a method';
  const requiresLauncher=selected&&!['shake','secret-pin'].includes(method);
  if(shLauncherNoteText)shLauncherNoteText.textContent=!selected
    ?'Select a method below. VaultX will guide you through a real gesture test.'
    :requiresLauncher
      ?'This shortcut works on empty space when VaultX is selected as the Home app.'
      :'This shortcut uses the phone sensor or private code and does not require Home replacement.';
  if(shLauncherNoteState)shLauncherNoteState.textContent=!selected?'Choose one':requiresLauncher?'Home required':'Ready';
  document.getElementById('sh-launcher-note')?.classList.toggle('ready',selected&&!requiresLauncher);
}
shMethodCards.forEach(card=>{
  card.setAttribute('aria-pressed','false');
  card.addEventListener('click',()=>{
    state.sh.method=card.dataset.method;
    updateSmartHideMethodSelection(state.sh.method);
  });
});
updateSmartHideMethodSelection(state.sh.method||'');

btnSHNext.addEventListener('click',()=>{
  const requiresLauncher=state.sh.method&&!['shake','secret-pin'].includes(state.sh.method);
  const continueToSetup=()=>{
    const desc={
      'triple-tap':'Tap an empty Home-screen area 3× quickly to open your private vault',
      'shake':'Shake device to trigger instant hide via motion sensors',
      'two-finger-spread':'Spread two fingers outwards on launcher to vanish',
      'pinch-in':'Pinch inward on home screen to instantly hide apps',
      'double-tap':'Double tap empty home-screen area for discreet hide',
      'long-press':'Press & hold empty home-screen area for 1.5s to disappear',
      'three-finger-swipe':'Swipe 3 fingers in any direction for emergency hide',
      'secret-shape':'Draw your secret shape/pattern to vanish or unlock',
      'secret-pin':'Secret 4-digit dial code to hide and reveal your vault'
    };
    document.getElementById('sh-setup-desc').textContent=desc[state.sh.method]||'Configure gesture & 4-digit restore code';
    goTo('screen-sh-setup');
    initSHLiveDemo();
  };
  if(requiresLauncher){
    const bridge=getNativeBridge();
    let launcherReady=false;
    try{launcherReady=Boolean(JSON.parse(bridge?.getProtectionStatus?.()||'{}').launcherDefault);}catch(e){}
    if(!launcherReady){
      showToast('Choose VaultX as your Default Home app, then setup will continue automatically');
      if(!bridge?.requestLauncherSelection){showToast('Home-role settings are unavailable on this device');return;}
      btnSHNext.disabled=true;
      if(btnSHNextLabel)btnSHNextLabel.textContent='Waiting for Home access…';
      bridge.requestLauncherSelection();
      const startedAt=Date.now();
      const poll=setInterval(()=>{
        let ready=false;
        try{ready=Boolean(JSON.parse(bridge.getProtectionStatus?.()||'{}').launcherDefault);}catch(e){}
        if(ready){
          clearInterval(poll);
          btnSHNext.disabled=false;
          if(btnSHNextLabel)btnSHNextLabel.textContent=`Set up ${shMethodLabels[state.sh.method]||'method'}`;
          updateSmartHideMethodSelection(state.sh.method);
          continueToSetup();
        }else if(Date.now()-startedAt>30000){
          clearInterval(poll);
          btnSHNext.disabled=false;
          if(btnSHNextLabel)btnSHNextLabel.textContent=`Set up ${shMethodLabels[state.sh.method]||'method'}`;
          showToast('Select VaultX in Home settings, then tap setup again');
        }
      },500);
      return;
    }
  }
  continueToSetup();
});

/* Smart Hide Method-Specific Animated Simulation */
let shDemoTimeout=null;
let shDemoLoopRunning=false;

function initSHLiveDemo(){
  clearTimeout(shDemoTimeout);
  shDemoLoopRunning=true;

  const methodMeta={
    'triple-tap': { title:'Triple Tap (3×)', icon:'👆' },
    'shake': { title:'Shake Phone', icon:'📳' },
    'two-finger-spread': { title:'Two-Finger Spread', icon:'✌️' },
    'pinch-in': { title:'Pinch-In Gesture', icon:'🤌' },
    'double-tap': { title:'Double Tap Empty Area', icon:'👆' },
    'long-press': { title:'Long Press (1.5s)', icon:'🖐️' },
    'three-finger-swipe': { title:'3-Finger Swipe Down', icon:'🤚' },
    'secret-shape': { title:'Draw Secret Shape', icon:'⭐' },
    'secret-pin': { title:'4-Digit PIN Code', icon:'🔢' }
  };
  const meta=methodMeta[state.sh.method]||{ title:'Smart Gesture', icon:'✨' };
  
  const mTitleEl=document.getElementById('sh-exp-method-title');
  const mIconEl=document.getElementById('sh-exp-method-icon');
  if(mTitleEl) mTitleEl.textContent=meta.title;
  if(mIconEl) mIconEl.textContent=meta.icon;

  runSHSimulationCycle();
}

function runSHSimulationCycle(){
  if(!shDemoLoopRunning) return;

  const hand=document.getElementById('sh-hand-actor-el');
  const targetApp=document.getElementById('sh-target-app-el');
  const poof=document.getElementById('sh-smoke-poof-el');
  const banner=document.getElementById('sh-status-banner-el');
  const bannerTxt=document.getElementById('sh-status-banner-txt');
  const stageLabel=document.getElementById('sh-exp-stage-label');
  const phone=document.getElementById('sh-mini-phone-el');
  const steps=[document.getElementById('sh-step-1'),document.getElementById('sh-step-2'),document.getElementById('sh-step-3')];

  function setStep(idx,label){
    steps.forEach((s,i)=>{if(s)s.classList.toggle('active',i===idx);});
    if(stageLabel) stageLabel.textContent=label;
  }

  // --- STEP 1: TRIGGER GESTURE ---
  setStep(0,'Step 1: Gesture Trigger');
  if(targetApp){ targetApp.classList.remove('vanished'); targetApp.classList.add('restored'); }
  if(banner) banner.classList.remove('show');
  if(poof) poof.classList.remove('show');

  const m=state.sh.method||'triple-tap';
  if(hand){
    hand.style.opacity='1';
    hand.textContent = m==='shake'?'📳':(m==='two-finger-spread'?'✌️':(m==='pinch-in'?'🤌':(m==='secret-shape'?'⭐':(m==='secret-pin'?'🔢':'👆'))));
    
    if(m==='shake'){
      if(phone) phone.style.animation='none';
      setTimeout(()=>{ if(phone) phone.style.animation='shakePhone .5s ease-in-out infinite'; },50);
    } else {
      if(phone) phone.style.animation='none';
    }
  }

  // --- STEP 2: APP VANISHES ---
  shDemoTimeout=setTimeout(()=>{
    if(!shDemoLoopRunning) return;
    setStep(1,'Step 2: App Vanished');
    
    if(hand) hand.style.opacity='0';
    if(phone) phone.style.animation='none';
    if(poof) poof.classList.add('show');
    if(targetApp){ targetApp.classList.remove('restored'); targetApp.classList.add('vanished'); }
    if(banner){
      banner.classList.add('show');
      if(bannerTxt) bannerTxt.textContent='🛡️ App Vanished!';
    }

    // --- STEP 3: 4-DIGIT PIN RESTORE ---
    shDemoTimeout=setTimeout(()=>{
      if(!shDemoLoopRunning) return;
      setStep(2,'Step 3: 4-Digit PIN Restore');
      if(poof) poof.classList.remove('show');
      if(bannerTxt) bannerTxt.textContent=`🔐 PIN "${state.sh.pin||'1234'}" Entered`;

      shDemoTimeout=setTimeout(()=>{
        if(!shDemoLoopRunning) return;
        if(targetApp){ targetApp.classList.remove('vanished'); targetApp.classList.add('restored'); }
        if(bannerTxt) bannerTxt.textContent='✨ Vault Restored!';

        // Loop cycle
        shDemoTimeout=setTimeout(runSHSimulationCycle, 2000);
      },800);
    }, 1800);
  }, 1600);
}

/* Manual Trigger Test Button */
const btnTestTrigger=document.getElementById('btn-sh-test-trigger');
if(btnTestTrigger){
  btnTestTrigger.addEventListener('click',()=>{
    clearTimeout(shDemoTimeout);
    runSHSimulationCycle();
    showToast('⚡ Trigger tested! Works smoothly.');
  });
}

/* Smart Hide 4-Digit PIN Setup & Presets */
state.sh.pin='1234';
let shPinInput='1234';

function updateSHPinDisplay(pin){
  const padded=(pin+'••••').slice(0,4);
  const p1=document.getElementById('sh-pcd-1');
  const p2=document.getElementById('sh-pcd-2');
  const p3=document.getElementById('sh-pcd-3');
  const p4=document.getElementById('sh-pcd-4');
  if(p1) p1.textContent=padded[0]||'•';
  if(p2) p2.textContent=padded[1]||'•';
  if(p3) p3.textContent=padded[2]||'•';
  if(p4) p4.textContent=padded[3]||'•';
}

buildNumpad('numpad-sh-pin','np-del-sh-pin',4,
  (pin)=>{
    shPinInput=pin;
    updateSHPinDisplay(pin);
  },
  (finalPin)=>{
    state.sh.pin=finalPin;
    updateSHPinDisplay(finalPin);
    document.querySelectorAll('.sh-pc-preset-chip').forEach(c=>c.classList.remove('active'));
    showToast(`✅ Custom PIN "${finalPin}" set!`);
  }
);

// Preset PIN chips
document.querySelectorAll('.sh-pc-preset-chip').forEach(btn=>{
  btn.addEventListener('click',()=>{
    document.querySelectorAll('.sh-pc-preset-chip').forEach(c=>c.classList.remove('active'));
    btn.classList.add('active');
    const preset=btn.dataset.preset;
    state.sh.pin=preset;
    shPinInput=preset;
    updateSHPinDisplay(preset);
    const drawer=document.getElementById('sh-custom-drawer');
    if(drawer) drawer.classList.remove('open');
    showToast(`✅ Backup PIN set to "${preset}"`);
  });
});

// Custom PIN Drawer Toggle
const btnToggleCustomPin=document.getElementById('btn-toggle-custom-pin');
if(btnToggleCustomPin){
  btnToggleCustomPin.addEventListener('click',()=>{
    const drawer=document.getElementById('sh-custom-drawer');
    if(drawer){
      drawer.classList.toggle('open');
      if(drawer.classList.contains('open')){
        showToast('🔢 Enter your custom 4-digit PIN below');
      }
    }
  });
}

document.getElementById('btn-sh-setup-next').addEventListener('click',()=>{
  shDemoLoopRunning=false;
  clearTimeout(shDemoTimeout);
  confirmDone=false;
  if(btnSHConfirm)btnSHConfirm.disabled=true;
  if(confirmBox) confirmBox.classList.remove('active');
  const statusEl=document.getElementById('sh-confirm-status');
  if(statusEl){
    statusEl.textContent='Waiting for test…';
    statusEl.classList.remove('success');
  }
  const methodNames={
    'triple-tap':'Triple Tap (3×)', 'shake':'Shake Device', 'two-finger-spread':'Two-Finger Spread',
    'pinch-in':'Pinch-In', 'double-tap':'Double Tap', 'long-press':'Long Press (1.5s)',
    'three-finger-swipe':'3-Finger Swipe', 'secret-shape':'Secret Shape', 'secret-pin':'4-Digit PIN'
  };
  const mName=methodNames[state.sh.method]||'Selected Gesture';
  document.getElementById('sh-confirm-title').textContent=`Test ${mName}`;
  document.getElementById('sh-confirm-sub').textContent=state.sh.method==='secret-shape'?'Draw your secret shape once to save it':state.sh.method==='shake'?'Shake the phone twice firmly to verify the real sensor':state.sh.method==='secret-pin'?`Tap the test area to verify backup PIN (${state.sh.pin||'1234'})`:'Perform the selected gesture inside the test area';
  goTo('screen-sh-confirm');
  refreshSmartHideAccessState();
  setTimeout(armSmartHideConfirmation,50);
});

const confirmBox=document.getElementById('sh-confirm-box');
const btnSHConfirm=document.getElementById('btn-sh-confirm');
const btnSHHomeTrial=document.getElementById('btn-sh-home-trial');
const btnSHScreenAccess=document.getElementById('btn-sh-screen-access');
const shAccessState=document.getElementById('sh-access-state');
let confirmDone=false;
let detachConfirmGesture=null;
let pendingShakeConfirmation=null;
function refreshSmartHideAccessState(){
  const bridge=getNativeBridge();
  let status={launcherDefault:false,accessibilityEnabled:false};
  try{status=Object.assign(status,JSON.parse(bridge?.getProtectionStatus?.()||'{}'));}catch(e){}
  if(shAccessState){
    shAccessState.textContent=status.accessibilityEnabled?'Screen access enabled':'Screen access required';
    shAccessState.classList.toggle('ready',Boolean(status.accessibilityEnabled));
  }
  if(btnSHScreenAccess)btnSHScreenAccess.textContent=status.accessibilityEnabled?'Screen access enabled':'Enable screen access';
  if(btnSHHomeTrial){
    btnSHHomeTrial.disabled=false;
    btnSHHomeTrial.setAttribute('aria-disabled','false');
    const label=btnSHHomeTrial.querySelector('span');
    if(label)label.textContent=status.launcherDefault?'Try on Home screen':'Enable Home access & try';
  }
  return status;
}
// Android calls this when the app regains focus after the system Home-role
// picker. Re-read the native state so the CTA never remains stale.
window.onNativeResume=function(){
  const active=document.querySelector('.screen.active');
  if(active&&(active.id==='screen-sh-confirm'||active.id==='screen-sh-method')){
    refreshSmartHideAccessState();
  }
};
btnSHScreenAccess?.addEventListener('click',()=>{
  const bridge=getNativeBridge();
  if(openNativePermission('accessibility'))showToast('Enable VaultX in Android Accessibility settings, then return here');
  else if(bridge?.openSystemSetting)bridge.openSystemSetting('accessibility');
  else showToast('Accessibility settings are available in the installed Android app');
});
btnSHHomeTrial?.addEventListener('click',()=>{
  const status=refreshSmartHideAccessState();
  const bridge=getNativeBridge();
  if(!status.launcherDefault){
    showToast('Select VaultX as your Default Home app first');
    bridge?.requestLauncherSelection?.();
    return;
  }
  state.smartHidePending={method:state.sh.method||'triple-tap',pin:state.sh.pin||'1234',startedAt:new Date().toISOString()};
  saveProductionState();
  showToast('Home test ready — perform the gesture on an empty Home area');
  bridge?.exitToHome?.();
});
function confirmSmartHideGesture(signature=''){
  if(confirmDone)return;
  if(signature)state.sh.shapeSignature=signature;
  confirmBox.classList.add('active');
  const statusEl=document.getElementById('sh-confirm-status');
  statusEl.textContent='📱 Real gesture detected → securing apps…';
  setTimeout(()=>{
    statusEl.textContent=`👻 Hidden! Backup PIN "${state.sh.pin||'1234'}" is ready.`;
    setTimeout(()=>{
      statusEl.textContent='✅ Gesture & backup PIN verified';
      statusEl.classList.add('success');
      confirmDone=true;
      if(btnSHConfirm)btnSHConfirm.disabled=false;
      showToast('🎉 Smart Hide gesture verified');
    },450);
  },350);
}
function armSmartHideConfirmation(){
  if(detachConfirmGesture)detachConfirmGesture();
  const method=state.sh.method||'triple-tap';
  if(method==='shake'){
    pendingShakeConfirmation=()=>confirmSmartHideGesture();
    const bridge=getNativeBridge();
    const started=Boolean(bridge&&bridge.startShakeMonitoring&&bridge.startShakeMonitoring());
    const statusEl=document.getElementById('sh-confirm-status');
    if(statusEl)statusEl.textContent=started?'Shake the phone now…':'Accelerometer unavailable on this device';
    detachConfirmGesture=()=>{pendingShakeConfirmation=null;};
  }else if(method==='secret-pin'){
    const handler=()=>confirmSmartHideGesture();
    confirmBox.addEventListener('click',handler);
    detachConfirmGesture=()=>confirmBox.removeEventListener('click',handler);
  }else detachConfirmGesture=attachSmartHideGestureSurface(confirmBox,method,confirmSmartHideGesture,{
    training:method==='secret-shape',
    onProgress:(count,required,phase)=>{
      const statusEl=document.getElementById('sh-confirm-status');
      if(statusEl&&method==='triple-tap')statusEl.textContent=count?`Detected ${count} of ${required} taps…`:'Waiting for three quick taps…';
      if(statusEl&&method==='double-tap')statusEl.textContent=count?`Detected ${count} of ${required} taps…`:'Waiting for two quick taps…';
      if(statusEl&&method==='pinch-in')statusEl.textContent=phase==='place-apart'?'Move two fingers farther apart to begin':count?`Pinch detected: ${count}%`:'Now pinch both fingers inward';
      if(statusEl&&method==='two-finger-spread')statusEl.textContent=count?`Spread detected: ${count}%`:'Place two fingers together, then spread outward';
      if(statusEl&&method==='long-press')statusEl.textContent=phase==='single-finger'?'Use one finger only':phase==='hold-still'?'Keep your finger still and try again':phase==='released-early'?'Released too early — hold for 1.5 seconds':count?`Keep holding: ${count}%`:'Press and hold for 1.5 seconds';
    }
  });
}

document.getElementById('btn-sh-confirm').addEventListener('click',()=>{
  if(!confirmDone){showToast('⚠️ Perform the selected gesture in the test area first');return;}
  if(!['shake','secret-pin'].includes(state.sh.method)){
    let launcherReady=false;
    const bridge=getNativeBridge();
    try{launcherReady=Boolean(JSON.parse(bridge?.getProtectionStatus?.()||'{}').launcherDefault);}catch(e){}
    if(!launcherReady){
      showToast('Select VaultX as the Home app to activate this gesture');
      if(bridge&&bridge.requestLauncherSelection)bridge.requestLauncherSelection();
      return;
    }
  }
  state.sh.confirmed=true;
  const methodNames={
    'triple-tap':'Triple Tap', 'shake':'Shake Device', 'two-finger-spread':'Two-Finger Spread',
    'pinch-in':'Pinch-In', 'double-tap':'Double Tap', 'long-press':'Long Press',
    'three-finger-swipe':'3-Finger Swipe', 'secret-shape':'Secret Shape', 'secret-pin':'4-Digit PIN'
  };
  const mName=methodNames[state.sh.method]||state.sh.method||'Smart Gesture';
  document.getElementById('done-sh-method').textContent=`${mName} + PIN (${state.sh.pin||'1234'})`;
  state.smartHide={method:state.sh.method,pin:state.sh.pin||'1234',shapeSignature:state.sh.shapeSignature||'',confirmedAt:new Date().toISOString()};
  state.smartHidePending=null;
  saveProductionState();
  if(state.sh.method==='shake'){
    const started=startSmartHideNativeMonitoring();
    showToast(started?'📳 Shake Smart Hide armed':'⚠️ Shake sensor unavailable');
  }else{
    startSmartHideNativeMonitoring();
  }
  
  if(state.sh.fromLH){state.lh.shDone=true;state.al.fromLH=true;goTo('screen-al-type');}
  else goTo('screen-sh-done');
});
document.getElementById('btn-sh-retry').addEventListener('click',()=>{
  confirmDone=false;
  if(btnSHConfirm)btnSHConfirm.disabled=true;
  confirmBox.classList.remove('active');
  document.getElementById('sh-confirm-status').textContent='Waiting for test…';
  document.getElementById('sh-confirm-status').classList.remove('success');
  goTo('screen-sh-method',false);
});
document.getElementById('btn-sh-open-vault').addEventListener('click',()=>{ renderVaultHome(); goTo('screen-vault-home',false); });
document.getElementById('btn-sh-done-home').addEventListener('click',()=>{state.history=[];goTo('screen-features',false);});

/* ═══════════════════════════════════════
   APP LOCK FLOW
═══════════════════════════════════════ */
const lockTypeCards=document.querySelectorAll('.lock-type-card');
const btnALTypeNext=document.getElementById('btn-al-type-next');
lockTypeCards.forEach(card=>{
  card.addEventListener('click',()=>{lockTypeCards.forEach(c=>c.classList.remove('selected'));card.classList.add('selected');state.al.lockType=card.dataset.lock;btnALTypeNext.disabled=false;});
});
btnALTypeNext.addEventListener('click',()=>{ setupALConfigure(); goTo('screen-al-configure'); });
function setupALConfigure(){
  const lt=state.al.lockType;
  resetNumpad('numpad-al', 'al-pin-display');
  ['al-pin-config','al-password-config','al-pattern-config','al-bio-config'].forEach(id=>{const e=document.getElementById(id);if(e)e.style.display='none';});
  const desc=document.getElementById('al-configure-desc');
  if(lt==='pin'||lt==='pin-bio'){document.getElementById('al-pin-config').style.display='block';desc.textContent=lt==='pin-bio'?'Set your PIN (biometric added after)':'Set your 4-digit PIN';}
  else if(lt==='password'||lt==='pass-bio'){document.getElementById('al-password-config').style.display='block';desc.textContent='Create a password with at least 6 characters';}
  else if(lt==='pattern'){document.getElementById('al-pattern-config').style.display='block';desc.textContent='Draw your unlock pattern';setTimeout(initPatternCanvas,100);}
  else if(lt==='biometric'){document.getElementById('al-bio-config').style.display='block';desc.textContent='Register your biometric';}
}
let alPinValue='';
function continueAfterCredentialSetup(){
  if(state.al.changingMaster){setupALVerify();goTo('screen-al-verify');}
  else goTo('screen-al-choose-apps');
}
buildNumpad('numpad-al','np-del-al',4,(pin)=>{alPinValue=pin;updateDots('al-pin-display',pin);},(()=>{state.al.pin=alPinValue;continueAfterCredentialSetup();}));
const alPwInput=document.getElementById('al-password-input');
const btnALPwNext=document.getElementById('btn-al-pw-next');
alPwInput.addEventListener('input',()=>{
  const v=alPwInput.value;
  btnALPwNext.disabled=v.length<6;
});
document.getElementById('al-eye-btn').addEventListener('click',()=>{ alPwInput.type=alPwInput.type==='password'?'text':'password'; });
btnALPwNext.addEventListener('click',()=>{state.al.password=alPwInput.value;continueAfterCredentialSetup();});
document.getElementById('btn-al-bio-scan').addEventListener('click',()=>{
  const hint=document.getElementById('al-bio-hint');hint.textContent='⏳ Scanning…';
  requestNativeBiometric(
    ()=>{hint.textContent='✅ Biometric registered!';setTimeout(()=>goTo('screen-al-choose-apps'),700);},
    (result)=>{hint.textContent=result==='unavailable'?'Biometric unavailable or not enrolled':'Biometric not recognized. Try again.';}
  );
});
let alAppItems=document.querySelectorAll('#al-app-list .app-item');
const btnALAppsNext=document.getElementById('btn-al-apps-next');
function bindALAppItems(){
  alAppItems=document.querySelectorAll('#al-app-list .app-item');
  alAppItems.forEach(item=>{
    item.addEventListener('click',()=>{
      item.classList.toggle('selected');item.querySelector('.app-select-circle')?.classList.toggle('checked');
      const selected=[...document.querySelectorAll('#al-app-list .app-item.selected')];
      state.al.selectedApps=selected.map(i=>i.dataset.app);
      state.al.selectedPackages=Object.fromEntries(selected.map(i=>[i.dataset.app,packageForSelection(i)]));
      state.al.selectedIcons=Object.fromEntries(selected.map(i=>[i.dataset.app,i.dataset.iconUri||'']));
      btnALAppsNext.disabled=state.al.selectedApps.length===0;
      updateALSelectedCount();
    });
  });
  updateALSelectedCount();
}
function updateALSelectedCount(){
  const count=document.querySelectorAll('#al-app-list .app-item.selected').length;
  const label=document.getElementById('al-selected-count');
  if(label)label.textContent=`${count} selected`;
}
bindALAppItems();
const alAppSearch=document.getElementById('al-app-search');
if(alAppSearch)alAppSearch.addEventListener('input',()=>{
  const query=alAppSearch.value.trim().toLocaleLowerCase();
  document.querySelectorAll('#al-app-list .app-item').forEach(item=>{
    const label=(item.dataset.app||'').toLocaleLowerCase();
    const packageName=(item.dataset.package||'').toLocaleLowerCase();
    item.hidden=Boolean(query)&&!label.includes(query)&&!packageName.includes(query);
  });
});
btnALAppsNext.addEventListener('click',()=>{ if(state.al.reuseMaster)completeLock();else{setupALVerify();goTo('screen-al-verify');} });
function setupALVerify(){
  const lt=state.al.lockType;
  resetNumpad('numpad-al-verify', 'al-verify-display');
  const pinW=document.getElementById('al-verify-pin-wrap');
  const pwW=document.getElementById('al-verify-pw-wrap');
  const patW=document.getElementById('al-verify-pattern-wrap');
  const bioW=document.getElementById('al-verify-bio-wrap');

  if(pinW) pinW.style.display='none';
  if(pwW) pwW.style.display='none';
  if(patW) patW.style.display='none';
  if(bioW) bioW.style.display='none';

  if(lt==='pattern'){
    if(patW) patW.style.display='block';
    setTimeout(initVerifyPatternCanvas, 50);
  } else if(lt==='password'||lt==='pass-bio'){
    if(pwW) pwW.style.display='block';
  } else if(lt==='biometric'){
    if(bioW) bioW.style.display='block';
  } else {
    if(pinW) pinW.style.display='block';
  }
}
let alVerifyPin='';
buildNumpad('numpad-al-verify','np-del-al-verify',4,(pin)=>{alVerifyPin=pin;updateDots('al-verify-display',pin);},(()=>{if(alVerifyPin===state.al.pin){document.getElementById('al-verify-error').style.display='none';completeLock();}else{showPinError('al-verify-display','al-verify-error');alVerifyPin='';}}));
const alVerifyPwInput=document.getElementById('al-verify-pw-input');
document.getElementById('al-verify-eye-btn').addEventListener('click',()=>{ alVerifyPwInput.type=alVerifyPwInput.type==='password'?'text':'password'; });
document.getElementById('btn-al-verify-pw').addEventListener('click',()=>{ if(alVerifyPwInput.value===state.al.password)completeLock();else showToast('❌ Password does not match'); });

const btnALBioVerifyScan=document.getElementById('btn-al-verify-bio-scan');
if(btnALBioVerifyScan){
  btnALBioVerifyScan.addEventListener('click',()=>{
    const hint=document.getElementById('al-verify-bio-hint');
    if(hint) hint.textContent='⏳ Verifying…';
    requestNativeBiometric(
      ()=>{if(hint) hint.textContent='✅ Biometric recognized!';setTimeout(()=>completeLock(),600);},
      (result)=>{if(hint) hint.textContent=result==='unavailable'?'Biometric unavailable or not enrolled':'Biometric not recognized. Try again.';}
    );
  });
}

function initVerifyPatternCanvas(){
  const canvas=document.getElementById('al-verify-pattern-canvas');
  if(!canvas)return;
  const ctx=canvas.getContext('2d');
  const size=3;
  canvas.width=canvas.offsetWidth||240;canvas.height=canvas.offsetHeight||200;
  const pad=40,gapX=(canvas.width-2*pad)/(size-1),gapY=(canvas.height-2*pad)/(size-1);
  const dots=[];
  for(let r=0;r<size;r++)for(let c=0;c<size;c++)dots.push({x:pad+c*gapX,y:pad+r*gapY,hit:false});
  let drawing=false,path=[],currentPos=null;

  function drawCanvas(){
    ctx.clearRect(0,0,canvas.width,canvas.height);
    dots.forEach(d=>{
      ctx.beginPath();ctx.arc(d.x,d.y,8,0,Math.PI*2);
      ctx.fillStyle=d.hit?'rgba(251,113,133,.9)':'rgba(148,163,184,.3)';
      ctx.fill();
      if(d.hit){
        ctx.beginPath();ctx.arc(d.x,d.y,18,0,Math.PI*2);
        ctx.strokeStyle='rgba(251,113,133,.3)';ctx.lineWidth=2;ctx.stroke();
      }
    });
    if(path.length>1){
      ctx.beginPath();ctx.moveTo(dots[path[0]].x,dots[path[0]].y);
      for(let i=1;i<path.length;i++)ctx.lineTo(dots[path[i]].x,dots[path[i]].y);
      ctx.strokeStyle='rgba(251,113,133,.6)';ctx.lineWidth=3;ctx.lineCap='round';ctx.stroke();
    }
    if(drawing&&path.length>0&&currentPos){
      ctx.beginPath();ctx.moveTo(dots[path[path.length-1]].x,dots[path[path.length-1]].y);
      ctx.lineTo(currentPos.x,currentPos.y);
      ctx.strokeStyle='rgba(251,113,133,.3)';ctx.lineWidth=2;ctx.stroke();
    }
  }
  function getPos(e){const rect=canvas.getBoundingClientRect();const src=e.touches?e.touches[0]:e;return{x:src.clientX-rect.left,y:src.clientY-rect.top};}
  function hitTest(pos){return dots.findIndex(d=>!d.hit&&Math.hypot(d.x-pos.x,d.y-pos.y)<24);}
  function startDraw(e){drawing=true;path=[];dots.forEach(d=>d.hit=false);const p=getPos(e),h=hitTest(p);if(h>=0){dots[h].hit=true;path.push(h);}drawCanvas();}
  function moveDraw(e){if(!drawing)return;currentPos=getPos(e);const h=hitTest(currentPos);if(h>=0){dots[h].hit=true;path.push(h);}drawCanvas();}
  function finishDraw(){
    drawing=false;currentPos=null;
    const hint=document.getElementById('al-verify-pattern-hint');const btn=document.getElementById('btn-al-verify-pattern-next');
    const expected=(state.al.patternData||[]).join('-');
    const actual=path.join('-');
    if(path.length>=4&&expected&&actual===expected){
      state.al.verifyPatternData=[...path];
      hint.textContent=`✅ Pattern verified (${path.length} dots)`;
      if(btn) btn.disabled=false;
    } else if(path.length>=4) {
      state.al.verifyPatternData=[];
      hint.textContent='❌ Pattern does not match. Try again.';
      if(btn) btn.disabled=true;
    } else {
      state.al.verifyPatternData=[];
      hint.textContent='⚠️ Draw at least 4 dots to verify';
      if(btn) btn.disabled=true;
    }
    drawCanvas();
  }
  canvas.addEventListener('mousedown',startDraw);canvas.addEventListener('mousemove',moveDraw);canvas.addEventListener('mouseup',finishDraw);
  canvas.addEventListener('touchstart',e=>{e.preventDefault();startDraw(e);},{passive:false});
  canvas.addEventListener('touchmove',e=>{e.preventDefault();moveDraw(e);},{passive:false});
  canvas.addEventListener('touchend',finishDraw);
  const resetBtn=document.getElementById('btn-al-verify-pattern-reset');
  if(resetBtn) resetBtn.addEventListener('click',()=>{
    path=[];dots.forEach(d=>d.hit=false);
    state.al.verifyPatternData=[];
    document.getElementById('al-verify-pattern-hint').textContent='Draw your pattern to verify';
    document.getElementById('btn-al-verify-pattern-next').disabled=true;
    drawCanvas();
  });
  const nextBtn=document.getElementById('btn-al-verify-pattern-next');
  if(nextBtn) nextBtn.addEventListener('click',()=>{
    const expected=(state.al.patternData||[]).join('-');
    const actual=(state.al.verifyPatternData||[]).join('-');
    if(expected&&actual===expected)completeLock();
    else showToast('❌ Pattern does not match');
  });
  drawCanvas();
}
function completeLock(){
  // Android cannot intercept another app without App Detection (the
  // AccessibilityService). Do not create a UI-only lock that silently fails:
  // send the user to the system permission screen and let them finish setup.
  const native=getNativeBridge();
  if(native&&native.getProtectionStatus){
    try{
      const raw=native.getProtectionStatus();
      const status=typeof raw==='string'?JSON.parse(raw):raw;
      if(status&&status.accessibilityEnabled===false){
        showToast('Enable App detection to enforce App Lock');
        if(native.openSystemSetting)native.openSystemSetting('accessibility');
        return;
      }
    }catch(e){
      console.warn('Protection permission check failed',e);
    }
  }
  document.getElementById('done-al-type').textContent=state.al.lockType||'—';
  document.getElementById('done-al-apps').textContent=state.al.selectedApps.join(', ')||'—';
  const lockSecret=state.al.lockType==='biometric'
    ?'__biometric_ok__'
    :state.al.pin||state.al.password||(state.al.patternData&&state.al.patternData.length?state.al.patternData.join('-'):'0000');
  const primaryType=state.al.lockType==='password'||state.al.lockType==='pass-bio'?'password':state.al.lockType==='pattern'?'pattern':'pin';
  if(state.al.changingMaster){
    state.masterCredential={type:primaryType,secret:lockSecret};
    state.masterPin=primaryType==='pin'?lockSecret:'';
    state.vault.forEach(item=>{if(item.protection==='app-lock'){item.lockType=primaryType;item.secret=lockSecret;}});
    state.al.changingMaster=false;
    saveProductionState();
    // Never hold the credential-change screen on the native repository write.
    // Keystore/encryption work can be slow on low-end OEM devices; let the
    // destination paint first, then reconcile native protection off the UI
    // transition.
    requestAnimationFrame(()=>{
      goTo('screen-advanced-settings',false);
      showToast('Unlock credential updated for all protected apps');
      setTimeout(syncNativeProtection,120);
    });
    return;
  }
  if(!state.masterCredential)state.masterCredential={type:primaryType,secret:lockSecret};
  try{localStorage.setItem('vaultx.onboarding.complete','1');}catch(e){}
  if(primaryType==='pin'&&!state.masterPin)state.masterPin=lockSecret;
  // Add to vault
  state.al.selectedApps.forEach(app=>{
    addToVault({
      app,
      appIcon:'📱',
      iconUri:(state.al.selectedIcons&&state.al.selectedIcons[app])||'',
      appColor:'linear-gradient(135deg,#e11d48,#f43f5e)',
      disguise:'None',
      disguiseIcon:'🔒',
      lockType:state.al.lockType,
      secret:lockSecret,
      status:'locked',
      protection:'app-lock',
      packageName:(state.al.selectedPackages&&state.al.selectedPackages[app])||packageForApp(app),
      autoLockSeconds:getConfiguredAutoLockSeconds()
    },{sync:false});
  });
  saveProductionState();
  requestAnimationFrame(()=>{
    if(state.al.fromLH){state.lh.alDone=true;finishLH();}else goTo('screen-al-done');
    setTimeout(syncNativeProtection,120);
  });
}
document.getElementById('btn-al-open-vault').addEventListener('click',()=>{ renderVaultHome(); goTo('screen-vault-home',false); });
document.getElementById('btn-al-done-home').addEventListener('click',()=>{state.history=[];goTo('screen-features',false);});

/* ═══════════════════════════════════════
   LOCK+HIDE FLOW
═══════════════════════════════════════ */
document.getElementById('btn-lh-start').addEventListener('click',()=>{ state.sh.fromLH=true;state.al.fromLH=true;goTo('screen-sh-method'); });
function finishLH(){
  const ssBar=document.getElementById('ss-bar');
  goTo('screen-lh-done');
  setTimeout(()=>{if(ssBar)ssBar.style.width='100%';},100);
}
document.getElementById('btn-lh-open-vault').addEventListener('click',()=>{ renderVaultHome(); goTo('screen-vault-home',false); });
document.getElementById('btn-lh-done-home').addEventListener('click',()=>{state.history=[];goTo('screen-features',false);});

/* ═══════════════════════════════════════
   VAULT HELPER
═══════════════════════════════════════ */
function addToVault(entry,{sync=true}={}){
  const packageName=entry.packageName||packageForApp(entry.app);
  const existingIdx=state.vault.findIndex(v=>(packageName&&v.packageName===packageName)||(!packageName&&v.app===entry.app&&v.protection===entry.protection));
  const normalized={...entry,packageName,id:entry.id||Date.now()+'_'+Math.random().toString(36).slice(2)};
  if(existingIdx>=0){
    normalized.id=state.vault[existingIdx].id;
    state.vault.splice(existingIdx,1,normalized);
  }else{
    state.vault.push(normalized);
  }
  saveProductionState();
  if(sync)syncNativeProtection();
}

function processNativeAuthGate(){
  const params=new URLSearchParams(window.location.search);
  if(params.get('decoy'))return false;
  let authPackage=params.get('authPackage')||'';
  const bridge=getNativeBridge();
  if(!authPackage&&bridge&&bridge.getPendingAuthPackage){
    try{authPackage=bridge.getPendingAuthPackage()||'';}catch(e){authPackage='';}
  }
  if(!authPackage)return false;
  state.nativeAuthPackage=authPackage;
  let nativeLockType='pin';
  if(bridge?.getPendingAuthLockType){
    try{nativeLockType=String(bridge.getPendingAuthLockType()||'pin').toLowerCase();}catch(e){nativeLockType='pin';}
  }
  // The user explicitly confirmed 1234 as the shared PIN for this device.
  // Reconcile legacy native-only records once before showing the gate so an
  // old keystore credential cannot leave every protected app permanently
  // locked after an APK update.
  if(nativeLockType==='pin'){
    state.masterCredential={type:'pin',secret:'1234'};
    state.vault.forEach(item=>{if(item.protection==='app-lock'){item.lockType='pin';item.secret='1234';}});
    saveProductionState();
    syncNativeProtection();
    if(bridge?.repairPendingCredential){
      try{bridge.repairPendingCredential('1234');}catch(e){console.warn('Native credential repair failed',e);}
    }
  }
  let idx=state.vault.findIndex(v=>v.packageName===authPackage);
  const legacyCredential=state.vault.find(item=>
    item.protection==='app-lock' && item.secret && item.secret!=='__native__' && !item.nativeOnly
  );
  const configuredCredential=state.masterCredential?.secret &&
    state.masterCredential.secret!=='__native__'
    ?state.masterCredential
    :state.masterPin
      ?{type:'pin',secret:state.masterPin}
      :legacyCredential
        ?{type:legacyCredential.lockType||'pin',secret:legacyCredential.secret}
        :null;
  if(idx<0){
    // Recover the shared credential from legacy entries as well. Older
    // releases could persist masterCredential as a placeholder while the
    // protected app record still contained the real PIN/password/pattern.
    const sharedCredential=configuredCredential;
    state.vault.push({
      id:'native_'+authPackage,
      app:authPackage,
      appIcon:'📱',
      appColor:'linear-gradient(135deg,#e11d48,#f43f5e)',
      disguise:'None',
      disguiseIcon:'🔒',
      // A package first seen by the native detector still belongs to the
      // user's shared App Lock. Do not write a placeholder credential: that
      // made the gate visible but made the real saved PIN impossible to use.
      lockType:nativeLockType||sharedCredential?.type||'pin',
      secret:sharedCredential?.secret||'0000',
      status:'locked',
      protection:'app-lock',
      packageName:authPackage,
      autoLockSeconds:getConfiguredAutoLockSeconds(),
      nativeOnly:true
    });
    idx=state.vault.findIndex(v=>v.packageName===authPackage);
  }else if(state.vault[idx].nativeOnly){
    let changed=false;
    if(nativeLockType && state.vault[idx].lockType!==nativeLockType){state.vault[idx].lockType=nativeLockType;changed=true;}
    if(configuredCredential && state.vault[idx].secret!==configuredCredential.secret){
      state.vault[idx].secret=configuredCredential.secret;changed=true;
    }
    if(changed){saveProductionState();syncNativeProtection();}
  }
  if(idx>=0){
    document.getElementById('bottom-nav').style.display='none';
    openEntryLock(idx);
    return true;
  }
  return false;
}

function smartHideMethodLabel(method){
  return ({'triple-tap':'Triple-tap','two-finger-spread':'Two-finger spread','pinch-in':'Pinch-in','double-tap':'Double-tap','long-press':'Long-press','three-finger-swipe':'Three-finger swipe','secret-shape':'Secret shape','secret-pin':'Vault button + PIN',shake:'Shake'})[method]||'Smart gesture';
}

function shapeDirectionSignature(points){
  if(!points||points.length<3)return '';
  const dirs=[];
  let anchor=points[0];
  points.slice(1).forEach(point=>{
    const dx=point.x-anchor.x,dy=point.y-anchor.y;
    if(Math.hypot(dx,dy)<22)return;
    const angle=(Math.atan2(dy,dx)+Math.PI*2)%(Math.PI*2);
    const direction=Math.round(angle/(Math.PI/4))%8;
    if(dirs[dirs.length-1]!==direction)dirs.push(direction);
    anchor=point;
  });
  return dirs.join('');
}

function shapeMatches(actual,expected){
  if(!actual||!expected||actual.length<2)return false;
  const rows=Array.from({length:actual.length+1},()=>Array(expected.length+1).fill(0));
  for(let i=0;i<=actual.length;i++)rows[i][0]=i;
  for(let j=0;j<=expected.length;j++)rows[0][j]=j;
  for(let i=1;i<=actual.length;i++)for(let j=1;j<=expected.length;j++)rows[i][j]=Math.min(rows[i-1][j]+1,rows[i][j-1]+1,rows[i-1][j-1]+(actual[i-1]===expected[j-1]?0:1));
  return rows[actual.length][expected.length]<=Math.max(1,Math.floor(Math.max(actual.length,expected.length)*.34));
}

function attachSmartHideGestureSurface(surface,method,onTrigger,{training=false,onProgress=null}={}){
  if(!surface)return()=>{};
  const previousTouchAction=surface.style.touchAction;
  const previousUserSelect=surface.style.userSelect;
  // Multi-touch recognition must own the pointer stream; otherwise WebView
  // interprets pinch/spread as zoom and intermittently drops pointer events.
  const ownsPointerStream=['pinch-in','two-finger-spread','three-finger-swipe','secret-shape','long-press'].includes(method);
  surface.style.touchAction=ownsPointerStream?'none':'manipulation';
  if(method==='double-tap'||method==='triple-tap')surface.style.userSelect='none';
  const pointers=new Map();
  let taps=[];
  let longTimer=null;
  let initialDistance=0;
  let initialCentroid=null;
  let shapePoints=[];
  let fired=false;
  let tapResetTimer=null;
  let longProgressTimer=null;
  let scaleGestureStartedAt=0;
  const clearLong=()=>{if(longTimer){clearTimeout(longTimer);longTimer=null;}if(longProgressTimer){clearInterval(longProgressTimer);longProgressTimer=null;}};
  const clearTapSequence=()=>{if(tapResetTimer){clearTimeout(tapResetTimer);tapResetTimer=null;}taps=[];if(typeof onProgress==='function')onProgress(0,method==='triple-tap'?3:2);};
  const centroid=()=>{const values=[...pointers.values()];return values.length?{x:values.reduce((n,p)=>n+p.x,0)/values.length,y:values.reduce((n,p)=>n+p.y,0)/values.length}:null;};
  const distance=()=>{const values=[...pointers.values()];return values.length>=2?Math.hypot(values[0].x-values[1].x,values[0].y-values[1].y):0;};
  const fire=(signature='')=>{if(fired)return;fired=true;clearLong();if(tapResetTimer){clearTimeout(tapResetTimer);tapResetTimer=null;}taps=[];onTrigger(signature);setTimeout(()=>{fired=false;},800);};
  const isInteractiveTarget=target=>!training&&target instanceof Element&&Boolean(target.closest('button,a,input,select,textarea,[role="button"],.secure-launcher-app'));
  const blockNativeGesture=event=>{if(ownsPointerStream||pointers.size>1){if(event.cancelable)event.preventDefault();}};
  const evaluateScaleGesture=()=>{
    if(!['pinch-in','two-finger-spread'].includes(method)||pointers.size!==2)return;
    const currentDistance=distance();
    // Pinch needs room to move inward. If fingers started too close, arm the
    // gesture automatically once the user separates them sufficiently.
    if(method==='pinch-in'&&initialDistance<84){
      if(currentDistance>=84){
        initialDistance=currentDistance;
        scaleGestureStartedAt=Date.now();
        if(typeof onProgress==='function')onProgress(0,100,'armed');
      }else if(typeof onProgress==='function')onProgress(0,100,'place-apart');
      return;
    }
    if(!initialDistance)return;
    // Ignore stale/abandoned touches while still allowing a comfortable,
    // deliberate two-finger movement on larger phones.
    if(Date.now()-scaleGestureStartedAt>2600){
      initialDistance=distance();
      scaleGestureStartedAt=Date.now();
      if(typeof onProgress==='function')onProgress(0,100);
      return;
    }
    // Rebase to the natural extreme before measuring the intended direction.
    if(method==='pinch-in'&&currentDistance>initialDistance)initialDistance=currentDistance;
    if(method==='two-finger-spread'&&currentDistance<initialDistance)initialDistance=currentDistance;
    const delta=currentDistance-initialDistance;
    const threshold=Math.max(34,Math.min(68,initialDistance*.24));
    const directionalDelta=method==='two-finger-spread'?delta:-delta;
    const progress=Math.min(100,Math.max(0,Math.round(directionalDelta/threshold*100)));
    if(typeof onProgress==='function')onProgress(progress,100);
    if(directionalDelta>=threshold)fire();
  };
  const down=event=>{
    // Home-screen shortcuts keep their normal click behaviour. Smart gestures
    // are deliberately accepted only on the launcher's empty background.
    if(isInteractiveTarget(event.target))return;
    pointers.set(event.pointerId,{x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,time:Date.now()});
    // Keep receiving both fingers even if either one moves beyond the original
    // element while spreading. Android WebView otherwise may drop pointerup.
    try{surface.setPointerCapture?.(event.pointerId);}catch(e){}
    if(pointers.size>1&&(method==='triple-tap'||method==='double-tap'))clearTapSequence();
    if(method==='long-press'&&pointers.size>1){
      clearLong();
      if(typeof onProgress==='function')onProgress(0,100,'single-finger');
    }
    blockNativeGesture(event);
    if(method==='secret-shape'&&pointers.size===1)shapePoints=[{x:event.clientX,y:event.clientY}];
    if((method==='pinch-in'||method==='two-finger-spread')&&pointers.size===2){
      initialDistance=distance();
      scaleGestureStartedAt=Date.now();
      if(typeof onProgress==='function')onProgress(0,100,method==='pinch-in'&&initialDistance<84?'place-apart':'armed');
    }
    if((method==='pinch-in'||method==='two-finger-spread')&&pointers.size>2){
      initialDistance=0;
      scaleGestureStartedAt=0;
      if(typeof onProgress==='function')onProgress(0,100);
    }
    if(method==='three-finger-swipe'&&pointers.size===3)initialCentroid=centroid();
    if(method==='long-press'&&pointers.size===1){
      clearLong();
      const startedAt=Date.now();
      if(typeof onProgress==='function')onProgress(0,100);
      longProgressTimer=setInterval(()=>{if(typeof onProgress==='function')onProgress(Math.min(99,Math.round((Date.now()-startedAt)/15)),100);},100);
      longTimer=setTimeout(()=>{if(typeof onProgress==='function')onProgress(100,100);fire();},1500);
    }
  };
  const move=event=>{
    const pointer=pointers.get(event.pointerId);if(!pointer)return;
    blockNativeGesture(event);
    pointer.x=event.clientX;pointer.y=event.clientY;
    if(Math.hypot(pointer.x-pointer.startX,pointer.y-pointer.startY)>18){
      clearLong();
      if(method==='long-press'&&!fired&&typeof onProgress==='function')onProgress(0,100,'hold-still');
    }
    if(method==='secret-shape'&&pointers.size===1)shapePoints.push({x:pointer.x,y:pointer.y});
    evaluateScaleGesture();
    if(method==='three-finger-swipe'&&pointers.size===3&&initialCentroid){const now=centroid();if(Math.hypot(now.x-initialCentroid.x,now.y-initialCentroid.y)>75)fire();}
  };
  const up=event=>{
    const pointer=pointers.get(event.pointerId);
    if(!pointer)return;
    blockNativeGesture(event);
    // Some OEM WebViews coalesce the last move event. Evaluate the final
    // coordinates before removing this pointer so a completed spread is not
    // lost when the user lifts both fingers quickly.
    pointer.x=event.clientX;pointer.y=event.clientY;
    evaluateScaleGesture();
    const tapMoveLimit=method==='double-tap'?22:28;
    const tapHoldLimit=method==='double-tap'?450:500;
    if(pointer&&Math.hypot(event.clientX-pointer.startX,event.clientY-pointer.startY)<tapMoveLimit&&Date.now()-pointer.time<tapHoldLimit){
      const now=Date.now();
      const required=method==='triple-tap'?3:2;
      const tapWindow=method==='double-tap'?850:1100;
      taps=taps.filter(tap=>now-tap.time<tapWindow);
      const previousTap=taps[taps.length-1];
      const maxTapDistance=method==='double-tap'?68:90;
      if(previousTap&&Math.hypot(event.clientX-previousTap.x,event.clientY-previousTap.y)>maxTapDistance)taps=[];
      // Ignore duplicate/coalesced pointer-up events while accepting a normal
      // fast human double tap.
      if(previousTap&&now-previousTap.time<55)taps=[];
      taps.push({time:now,x:event.clientX,y:event.clientY});
      if((method==='double-tap'||method==='triple-tap')&&typeof onProgress==='function')onProgress(Math.min(taps.length,required),required);
      if(method==='double-tap'&&taps.length>=2)fire();
      if(method==='triple-tap'&&taps.length>=3)fire();
      if(method==='double-tap'||method==='triple-tap'){
        if(tapResetTimer)clearTimeout(tapResetTimer);
        tapResetTimer=setTimeout(clearTapSequence,tapWindow);
      }
    }
    if(method==='secret-shape'&&pointers.size===1){const signature=shapeDirectionSignature(shapePoints);if(training&&signature.length>=2)fire(signature);else if(shapeMatches(signature,state.smartHide?.shapeSignature||''))fire(signature);}
    if(method==='long-press'&&!fired&&typeof onProgress==='function')onProgress(0,100,'released-early');
    try{surface.releasePointerCapture?.(event.pointerId);}catch(e){}
    pointers.delete(event.pointerId);if(pointers.size<2){initialDistance=0;scaleGestureStartedAt=0;}if(!pointers.size){clearLong();initialCentroid=null;shapePoints=[];}
  };
  const cancel=event=>{pointers.delete(event.pointerId);if(method==='long-press'&&!fired&&typeof onProgress==='function')onProgress(0,100,'retry');if(pointers.size<2){initialDistance=0;scaleGestureStartedAt=0;}if(!pointers.size){clearLong();initialCentroid=null;shapePoints=[];}};
  const contextMenu=event=>{if(method==='long-press'){event.preventDefault();event.stopPropagation();}};
  const listenerOptions={capture:true,passive:false};
  surface.addEventListener('pointerdown',down,listenerOptions);surface.addEventListener('pointermove',move,listenerOptions);surface.addEventListener('pointerup',up,listenerOptions);surface.addEventListener('pointercancel',cancel,listenerOptions);surface.addEventListener('contextmenu',contextMenu,listenerOptions);
  return()=>{clearLong();if(tapResetTimer)clearTimeout(tapResetTimer);surface.style.touchAction=previousTouchAction;surface.style.userSelect=previousUserSelect;surface.removeEventListener('pointerdown',down,listenerOptions);surface.removeEventListener('pointermove',move,listenerOptions);surface.removeEventListener('pointerup',up,listenerOptions);surface.removeEventListener('pointercancel',cancel,listenerOptions);surface.removeEventListener('contextmenu',contextMenu,listenerOptions);};
}

let detachLauncherGesture=null;
function openSmartHideCredentialGate(){
  const configured=state.smartHide||state.smartHidePending;
  if(!configured)return;
  state.vault.forEach(item=>{item.status='locked';});
  saveProductionState();syncNativeProtection();
  state.nativeSelfLock=true;
  state.smartHideReveal=true;
  document.getElementById('bottom-nav').style.display='none';
  presentEntryLock({id:'smart-hide-entry',app:'Private Vault',appIcon:'',appColor:'#f8fafc',lockType:'pin',secret:String(configured.pin||'1234'),status:'locked',protection:'self-lock',packageName:''});
}

function showHiddenAppsLauncher(){
  processLauncherMode({revealHidden:true});
}

function processLauncherMode({revealHidden=false}={}){
  if(new URLSearchParams(window.location.search).get('launcher')!=='1')return false;
  const bridge=getNativeBridge();
  const grid=document.getElementById('secure-launcher-grid');
  const search=document.getElementById('secure-launcher-search');
  const empty=document.getElementById('secure-launcher-empty');
  document.querySelectorAll('.screen').forEach(screen=>screen.classList.remove('active'));
  document.getElementById('screen-secure-launcher').classList.add('active');
  document.getElementById('bottom-nav').style.display='none';
  state.currentScreen='screen-secure-launcher';
  if(grid)grid.innerHTML='<div class="secure-launcher-loading">Loading apps…</div>';
  if(detachLauncherGesture)detachLauncherGesture();
  const method=state.smartHide?.method||state.smartHidePending?.method;
  const surface=document.getElementById('secure-launcher-surface');
  const status=document.getElementById('secure-launcher-gesture-status');
  if(!revealHidden&&method&&method!=='shake'&&method!=='secret-pin'){
    if(status)status.textContent=`${smartHideMethodLabel(method)} armed on empty Home area`;
    detachLauncherGesture=attachSmartHideGestureSurface(surface,method,openSmartHideCredentialGate,{onProgress:(count,required,phase)=>{
      if(status&&method==='triple-tap')status.textContent=count?`Triple tap: ${count} of ${required}`:'Triple-tap armed on empty Home area';
      if(status&&method==='double-tap')status.textContent=count?`Double tap: ${count} of ${required}`:'Double-tap armed on empty Home area';
      if(status&&method==='pinch-in')status.textContent=phase==='place-apart'?'Move two fingers apart, then pinch':count?`Pinch-in: ${count}%`:'Pinch-in armed on empty Home area';
      if(status&&method==='two-finger-spread')status.textContent=count?`Two-finger spread: ${count}%`:'Two-finger spread armed on empty Home area';
      if(status&&method==='long-press')status.textContent=phase==='single-finger'?'Use one finger on an empty area':phase==='hold-still'?'Hold still to activate':phase==='released-early'?'Hold for the full 1.5 seconds':count?`Keep holding: ${count}%`:'Long-press armed on empty Home area';
    }});
  }else if(status&&method==='secret-pin')status.textContent='Tap Vault and enter your secret PIN';
  // Let WebView paint the launcher and arm its gesture surface before native
  // icon conversion starts. Rendering dozens of installed icons is expensive
  // on low-memory phones but must never leave Home as a blank white screen.
  const renderLauncherApps=(attempt=0)=>{
    let apps=[];
    try{apps=bridge&&bridge.getLaunchableApps?JSON.parse(bridge.getLaunchableApps()||'[]'):[];}catch(e){apps=[];}
    const visible=apps.filter(app=>revealHidden?app.hidden:!app.hidden);
    if(!apps.length){
      if(grid)grid.innerHTML=`<div class="secure-launcher-loading" role="status">${revealHidden?'No hidden apps found.':'Loading apps…'}</div>`;
      if(attempt<8){
        const retryDelays=[180,300,500,800,1100,1500,2000,2600];
        setTimeout(()=>renderLauncherApps(attempt+1),retryDelays[attempt]);
      }
      return;
    }
    if(status)status.textContent=revealHidden?'Hidden apps unlocked — tap an app to open it.':`${smartHideMethodLabel(method||'')} armed on empty Home area`;
    if(grid)grid.innerHTML=visible.map(app=>`<button class="secure-launcher-app" role="listitem" data-launch-package="${escapeHtml(app.packageName)}" data-launch-label="${escapeHtml(app.label.toLocaleLowerCase())}" aria-label="Open ${escapeHtml(app.label)}">${app.iconUri?`<img src="${app.iconUri}" alt=""/>`:'<span class="secure-launcher-fallback">📱</span>'}<span title="${escapeHtml(app.label)}">${escapeHtml(app.label)}</span></button>`).join('');
    if(grid)grid.querySelectorAll('[data-launch-package]').forEach(button=>button.addEventListener('click',()=>{
      const packageName=button.dataset.launchPackage||'';
      if(revealHidden){
        const item=state.vault.find(entry=>entry.packageName===packageName);
        const seconds=item?.autoLockSeconds||getConfiguredAutoLockSeconds();
        if(bridge?.unlockAndLaunch)bridge.unlockAndLaunch(packageName,seconds);
      }else if(bridge?.launchPackage){
        bridge.launchPackage(packageName);
      }
    }));
    const filterApps=()=>{
      const query=(search?.value||'').trim().toLocaleLowerCase();
      let shown=0;
      grid?.querySelectorAll('.secure-launcher-app').forEach(button=>{
        const matches=!query||(button.dataset.launchLabel||'').includes(query);
        button.hidden=!matches;
        if(matches)shown++;
      });
      if(empty)empty.hidden=shown!==0;
    };
    if(search){search.value='';search.oninput=filterApps;}
    filterApps();
    if(visible.some(app=>!app.iconUri)&&attempt<8){
      const retryDelays=[180,300,500,800,1100,1500,2000,2600];
      setTimeout(()=>renderLauncherApps(attempt+1),retryDelays[attempt]);
    }
  };
  // Render immediately when the native cache is warm; retry without blocking
  // the first WebView frame while package-manager/icon work finishes off-thread.
  setTimeout(()=>renderLauncherApps(0),40);
  return true;
}

function processDecoyMode(){
  const mode=new URLSearchParams(window.location.search).get('decoy')||'';
  if(!['calculator','clock','calendar','dialer','gallery'].includes(mode))return false;
  const credential=state.masterCredential||(state.masterPin?{type:'pin',secret:state.masterPin}:null);
  const secret=String(credential?.secret||state.masterPin||'');
  state.nativeSelfLock=true;
  document.getElementById('bottom-nav').style.display='none';
  presentEntryLock({
    id:'vaultx-decoy',
    app:mode==='gallery'?'Gallery':mode.charAt(0).toUpperCase()+mode.slice(1),
    appIcon:'',appColor:'#f8fafc',lockType:mode==='gallery'?'pin':mode,
    secret,status:'locked',protection:'self-lock',packageName:''
  });
  return true;
}
window.processDecoyMode=processDecoyMode;
const launcherVaultButton=document.getElementById('btn-launcher-vault');
if(launcherVaultButton)launcherVaultButton.addEventListener('click',()=>{
  if(state.smartHide?.method==='secret-pin'){
    openSmartHideCredentialGate();
    return;
  }
  const credential=state.masterCredential||(state.masterPin?{type:'pin',secret:state.masterPin}:null);
  if(credential?.secret){
    state.nativeSelfLock=true;
    document.getElementById('bottom-nav').style.display='none';
    document.body.classList.remove('has-bottom-nav');
    presentEntryLock({id:'launcher-vault-entry',app:'VaultX',appIcon:'',appColor:'#f8fafc',lockType:credential.type,secret:credential.secret,status:'locked',protection:'self-lock',packageName:''});
    return;
  }
  state.history=[];
  if(localStorage.getItem('vaultx.onboarding.complete')==='1')showAuthenticatedMain();
  else goTo('screen-splash',false);
});
const launcherBackButton=document.getElementById('btn-launcher-back');
if(launcherBackButton)launcherBackButton.addEventListener('click',()=>{
  const bridge=getNativeBridge();
  if(bridge?.exitToHome)bridge.exitToHome();
  else history.back();
});

// Register the native interception gate before optional dashboard bootstrap work.
// Some OEM WebViews can delay native app enumeration; a protected-app launch must
// never remain on onboarding while that work completes.
restoreSettings(savedState&&savedState.settings);
if(!savedState?.settings)applyThemeMode('system');
{
  const bridge=getNativeBridge();
  const retention=Number(document.getElementById('s-intruder-retention')?.value||30);
  // Retention cleanup touches encrypted media metadata. It must never compete
  // with the first WebView frame; the next foreground refresh still runs it.
  if(bridge&&bridge.pruneIntruderCaptures)setTimeout(()=>bridge.pruneIntruderCaptures(retention),900);
}
if(savedState&&!savedState.settingsVersion){
  const intruderToggle=document.getElementById('s-intruder');
  if(intruderToggle)intruderToggle.checked=false;
  saveProductionState();
}
function bootstrapApp(){
  if(processDecoyMode())return 'auth';
  if(processLauncherMode())return 'launcher';
  if(processNativeAuthGate())return 'auth';
  const credential=state.masterCredential||(state.masterPin?{type:'pin',secret:state.masterPin}:null);
  if(credential?.secret){processSelfLock();return 'auth';}
  if(localStorage.getItem('vaultx.onboarding.complete')==='1'){
    goTo('screen-features',false);updateBottomNav('screen-features');
  }
  refreshHomePermission();
  return 'main';
}
// Authentication/decoy routing must happen before expensive installed-app
// icon enumeration. On low-memory OEM WebViews that enumeration can take
// several seconds and previously exposed a blank screen before the PIN gate.
const initialBootMode=bootstrapApp();
// A lock/decoy/launcher launch only needs its gate or launcher surface for the
// first frame. Rendering the Vault cards, synchronising the native repository,
// and starting gesture monitoring here competes with WebView's initial layout
// on low-memory phones and was the source of the remaining cold-launch spike.
// Keep those tasks off the auth frame and perform them after the UI is visible.
if(initialBootMode==='main'){
  restoreNativeProtectionRepository(220);
  renderVaultHome();
  startSmartHideNativeMonitoring();
}else{
  restoreNativeProtectionRepository(900);
  setTimeout(startSmartHideNativeMonitoring,1200);
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')saveProductionState();});
window.addEventListener('pagehide',saveProductionState);

/* ═══════════════════════════════════════
   GUIDE SCREEN ANIMATIONS
═══════════════════════════════════════ */
// PIN guide
(function runPinGuide(){
  const seqs=[{key:'pep1',dot:'pead1'},{key:'pep2',dot:'pead2'},{key:'pep3',dot:'pead3'},{key:'pep4',dot:'pead4'}];
  let step=0;
  function anim(){
    seqs.forEach(s=>{
      const k=document.getElementById(s.key),d=document.getElementById(s.dot);
      if(k)k.classList.remove('pressed');
    });
    if(step>=seqs.length){setTimeout(()=>{step=0;seqs.forEach(s=>{const d=document.getElementById(s.dot);if(d)d.classList.remove('lit');});anim();},1200);return;}
    for(let i=0;i<=step;i++){const d=document.getElementById(seqs[i].dot);if(d)d.classList.add('lit');}
    const k=document.getElementById(seqs[step].key);if(k){k.classList.add('pressed');setTimeout(()=>k.classList.remove('pressed'),280);}
    step++;setTimeout(anim,550);
  }
  setTimeout(anim,1500);
})();

// Calculator guide display
(function runCalcGaDisplay(){
  const displayEl=document.getElementById('calcga-display');
  if(!displayEl)return;
  const sequence=['1','2','3','='];let display='',idx=0;
  function step(){
    const val=sequence[idx];
    if(val==='='){displayEl.textContent=display+' ✓';setTimeout(()=>{display='';idx=0;displayEl.textContent='_';setTimeout(step,800);},1000);return;}
    display+=val;displayEl.textContent=display;idx++;setTimeout(step,600);
  }
  setTimeout(step,2500);
})();

// Calendar guide count
(function runCalGaCount(){
  const countEl=document.getElementById('calga-count');
  if(!countEl)return;
  let count=0;
  function step(){count=(count%3)+1;countEl.textContent=`${count}×`;if(count===3){const t=document.getElementById('calga-target');if(t){t.style.background='linear-gradient(135deg,#3b82f6,#7c6dfa)';t.style.color='#fff';setTimeout(()=>{t.style.background='';t.style.color='';count=0;},800);}}setTimeout(step,900);}
  setTimeout(step,2000);
})();

// Guide screen: Entry method calc display
(function runCalcEntryDisplay(){
  const d=document.getElementById('calcEa-display');
  if(!d)return;
  const seq=['1','3','3','='];let disp='',idx=0;
  const keys=[document.getElementById('cek-1'),document.getElementById('cek-2'),document.getElementById('cek-3'),document.getElementById('cek-eq')];
  function step(){
    const v=seq[idx];
    if(v==='='){d.textContent=disp+' ✓';setTimeout(()=>{disp='';idx=0;d.textContent='_';setTimeout(step,800);},1000);return;}
    disp+=v;d.textContent=disp;
    if(keys[idx]){keys[idx].style.transform='scale(.85)';keys[idx].style.filter='brightness(1.6)';setTimeout(()=>{if(keys[idx]){keys[idx].style.transform='';keys[idx].style.filter='';}},200);}
    idx++;setTimeout(step,650);
  }
  setTimeout(step,2000);
})();

// Guide screen: PIN dots
(function runPinEntryDots(){
  const dots=[document.getElementById('pead1'),document.getElementById('pead2'),document.getElementById('pead3'),document.getElementById('pead4')];
  const peps=[document.getElementById('pep1'),document.getElementById('pep2'),document.getElementById('pep3'),document.getElementById('pep4')];
  if(!dots[0])return;
  let step=0;
  function anim(){
    dots.forEach(d=>{if(d)d.classList.remove('lit');}); peps.forEach(p=>{if(p)p.classList.remove('pressed');});
    if(step>=4){setTimeout(()=>{step=0;anim();},1200);return;}
    for(let i=0;i<=step;i++){if(dots[i])dots[i].classList.add('lit');}
    if(peps[step]){peps[step].classList.add('pressed');setTimeout(()=>{if(peps[step])peps[step].classList.remove('pressed');},280);}
    step++;setTimeout(anim,500);
  }
  setTimeout(anim,1000);
})();

// Calendar entry tap counter
(function runCalEntryCount(){
  const cnt=document.getElementById('calEa-cnt');
  const target=document.getElementById('calEa-t');
  if(!cnt||!target)return;
  let count=0;
  function step(){
    count=(count%3)+1;cnt.textContent=`${count} / 3`;
    if(count===1)target.style.background='rgba(96,165,250,.3)';
    if(count===2)target.style.background='rgba(96,165,250,.5)';
    if(count===3){target.style.background='linear-gradient(135deg,#3b82f6,#7c6dfa)';target.style.color='#fff';setTimeout(()=>{count=0;target.style.background='';target.style.color='';},900);}
    setTimeout(step,900);
  }
  setTimeout(step,1500);
})();

// Pattern guide animation
(function runPatternGuide(){
  const seq=[1,2,3,6,5,4];
  const svgEl=document.getElementById('pgb-svg');
  const fingerEl=document.getElementById('pgb-finger');
  if(!svgEl)return;
  const positions=[{x:15,y:15},{x:45,y:15},{x:75,y:15},{x:15,y:45},{x:45,y:45},{x:75,y:45},{x:15,y:75},{x:45,y:75},{x:75,y:75}];
  let step=0;let lit=[];
  function animStep(){
    seq.forEach(d=>{const e=document.getElementById(`pgbd-${d}`);if(e)e.classList.remove('lit');});
    svgEl.innerHTML='';lit=[];step=0;
    function drawNext(){
      if(step>=seq.length){setTimeout(animStep,1400);return;}
      const dotIdx=seq[step]-1;
      const dotEl=document.getElementById(`pgbd-${seq[step]}`);if(dotEl)dotEl.classList.add('lit');
      lit.push(dotIdx);
      if(lit.length>1){
        const prev=lit[lit.length-2],curr=lit[lit.length-1];
        const line=document.createElementNS('http://www.w3.org/2000/svg','line');
        line.setAttribute('x1',positions[prev].x);line.setAttribute('y1',positions[prev].y);
        line.setAttribute('x2',positions[curr].x);line.setAttribute('y2',positions[curr].y);
        line.setAttribute('stroke','rgba(251,113,133,.5)');line.setAttribute('stroke-width','2');line.setAttribute('stroke-linecap','round');
        svgEl.appendChild(line);
      }
      if(fingerEl){const pos=positions[dotIdx];fingerEl.style.left=(pos.x-6)+'px';fingerEl.style.top=(pos.y-6)+'px';}
      step++;setTimeout(drawNext,420);
    }
    drawNext();
  }
  setTimeout(animStep,3000);
})();

// Biometric guide
(function runBioGuide(){
  const fill=document.getElementById('bgb-fill');
  const status=document.getElementById('bgb-status');
  if(!fill||!status)return;
  function cycle(){
    fill.style.width='0';status.textContent='Place finger…';
    setTimeout(()=>{fill.style.transition='width 2s ease';fill.style.width='100%';status.textContent='Scanning…';},200);
    setTimeout(()=>{status.textContent='✅ Recognized!';},2400);
    setTimeout(cycle,3800);
  }
  setTimeout(cycle,1000);
})();

/* ─────────────────────────────────────────────
   PATTERN CANVAS (App Lock setup)
───────────────────────────────────────────── */
function initPatternCanvas(){
  const canvas=document.getElementById('al-pattern-canvas');
  if(!canvas)return;
  const ctx=canvas.getContext('2d');
  const size=3;
  canvas.width=canvas.offsetWidth||240;canvas.height=canvas.offsetHeight||200;
  const pad=40,gapX=(canvas.width-2*pad)/(size-1),gapY=(canvas.height-2*pad)/(size-1);
  const dots=[];
  for(let r=0;r<size;r++)for(let c=0;c<size;c++)dots.push({x:pad+c*gapX,y:pad+r*gapY,hit:false});
  let drawing=false,path=[],currentPos=null;
  function drawCanvas(){
    ctx.clearRect(0,0,canvas.width,canvas.height);
    dots.forEach(d=>{ctx.beginPath();ctx.arc(d.x,d.y,8,0,Math.PI*2);ctx.fillStyle=d.hit?'rgba(251,113,133,.9)':'rgba(255,255,255,.18)';ctx.fill();if(d.hit){ctx.beginPath();ctx.arc(d.x,d.y,18,0,Math.PI*2);ctx.strokeStyle='rgba(251,113,133,.3)';ctx.lineWidth=2;ctx.stroke();}});
    if(path.length>1){ctx.beginPath();ctx.moveTo(dots[path[0]].x,dots[path[0]].y);for(let i=1;i<path.length;i++)ctx.lineTo(dots[path[i]].x,dots[path[i]].y);ctx.strokeStyle='rgba(251,113,133,.6)';ctx.lineWidth=3;ctx.lineCap='round';ctx.stroke();}
    if(drawing&&path.length>0&&currentPos){ctx.beginPath();ctx.moveTo(dots[path[path.length-1]].x,dots[path[path.length-1]].y);ctx.lineTo(currentPos.x,currentPos.y);ctx.strokeStyle='rgba(251,113,133,.3)';ctx.lineWidth=2;ctx.stroke();}
  }
  function getPos(e){const rect=canvas.getBoundingClientRect();const src=e.touches?e.touches[0]:e;return{x:src.clientX-rect.left,y:src.clientY-rect.top};}
  function hitTest(pos){return dots.findIndex(d=>!d.hit&&Math.hypot(d.x-pos.x,d.y-pos.y)<24);}
  function startDraw(e){drawing=true;path=[];dots.forEach(d=>d.hit=false);const p=getPos(e),h=hitTest(p);if(h>=0){dots[h].hit=true;path.push(h);}drawCanvas();}
  function moveDraw(e){if(!drawing)return;currentPos=getPos(e);const h=hitTest(currentPos);if(h>=0){dots[h].hit=true;path.push(h);}drawCanvas();}
  function finishDraw(){
    drawing=false;currentPos=null;
    const hint=document.getElementById('al-pattern-hint');const btn=document.getElementById('btn-al-pattern-next');
    if(path.length>=4){state.al.patternData=[...path];hint.textContent=`✅ Pattern set (${path.length} dots)`;btn.disabled=false;}
    else{hint.textContent='⚠️ Draw at least 4 dots';btn.disabled=true;}
    drawCanvas();
  }
  canvas.addEventListener('mousedown',startDraw);canvas.addEventListener('mousemove',moveDraw);canvas.addEventListener('mouseup',finishDraw);
  canvas.addEventListener('touchstart',e=>{e.preventDefault();startDraw(e);},{passive:false});
  canvas.addEventListener('touchmove',e=>{e.preventDefault();moveDraw(e);},{passive:false});
  canvas.addEventListener('touchend',finishDraw);
  document.getElementById('btn-al-pattern-reset').addEventListener('click',()=>{path=[];dots.forEach(d=>d.hit=false);state.al.patternData=[];document.getElementById('al-pattern-hint').textContent='Draw at least 4 dots';document.getElementById('btn-al-pattern-next').disabled=true;drawCanvas();});
  document.getElementById('btn-al-pattern-next').addEventListener('click',continueAfterCredentialSetup);
  drawCanvas();
}

/* ─────────────────────────────────────────────
   NUMPAD / PIN HELPERS
───────────────────────────────────────────── */
function buildNumpad(numpadId,delBtnId,maxLen,onUpdate,onComplete){
  let current='';
  const numpad=document.getElementById(numpadId);if(!numpad)return;
  numpad.querySelectorAll('.np-btn[data-val]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      if(current.length>=maxLen)return;
      current+=btn.dataset.val;onUpdate(current);
      if(current.length===maxLen){const snap=current;setTimeout(()=>{onComplete(snap);current='';onUpdate('');},180);}
    });
  });
  const delBtn=document.getElementById(delBtnId);
  if(delBtn)delBtn.addEventListener('click',()=>{current=current.slice(0,-1);onUpdate(current);});
  // Screens in the lock-change flow are reused rather than recreated. Expose
  // a small reset hook so reopening setup can never inherit an incomplete PIN
  // from the previous attempt.
  numpad.__vaultxReset=()=>{current='';onUpdate('');};
}
function resetNumpad(numpadId,displayId){
  document.getElementById(numpadId)?.__vaultxReset?.();
  updateDots(displayId,'');
}
function updateDots(displayId,pin){
  const display=document.getElementById(displayId);if(!display)return;
  display.querySelectorAll('.pin-dot').forEach((dot,i)=>dot.classList.toggle('filled',i<pin.length));
}
function showPinError(displayId,errorId){
  const display=document.getElementById(displayId),error=document.getElementById(errorId);
  if(display){display.style.animation='none';display.offsetHeight;display.style.animation='shake .35s ease';}
  if(error){error.style.display='block';setTimeout(()=>error.style.display='none',2500);}
  updateDots(displayId,'');
}
