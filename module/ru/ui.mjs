import {displayName} from './content.mjs';
import {translateText, lexicon} from './lexicon.mjs';

export function translateRoot(root, {actorName=null}={}) {
  if(!root?.querySelectorAll) return;
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  const skip='script,style,textarea,[contenteditable="true"],.ru-identity-name,.ru-identity-more,.bio-body,.editor-content,.journal-entry-content,.chat-message .message-sender';
  let node;
  while((node=walker.nextNode())) {
    const value=node.nodeValue,trim=value.trim();
    if(!trim || trim===actorName || node.parentElement?.closest(skip)) continue;
    const exact=Object.hasOwn(lexicon,trim) ? lexicon[trim] : displayName(trim);
    const tr=exact!==trim?value.replace(trim,exact):translateText(value);
    if(tr!==value) node.nodeValue=tr;
  }
  for(const el of root.querySelectorAll('[title],[placeholder],[aria-label]')) for(const attr of ['title','placeholder','aria-label']) {
    const value=el.getAttribute(attr);if(!value||value===actorName||el.closest?.(skip))continue;
    const tr=translateText(value);if(tr!==value)el.setAttribute(attr,tr);
  }
  // Stored Russian titles are resolved by canonicalName in the rules.
  for(const input of root.querySelectorAll('input[type="text"]')) {
    if(input.name==='name'&&actorName) continue;
    if(input.name==='name'||/system\.(powers|levels)\..*\.name$/.test(input.name)) {
      const tr=displayName(input.value);if(tr!==input.value)input.value=tr;
    }
  }
}
const observers=new WeakMap();
function localizeApplication(app,html) {
  const root=html?.querySelectorAll?html:html?.[0];if(!root)return;
  const isSystem=app?.options?.classes?.includes?.('vtm-v20')||root.closest?.('.vtm-v20')||root.matches?.('.vtm-v20')||root.querySelector('.vtm-v20')||app?.document?.pack?.startsWith('vtm-v20.')||app?.collection?.collection?.startsWith('vtm-v20.')||/compendium|settings-config/.test(root.id||'');
  if(!isSystem)return;
  const actorName=app?.document?.documentName==='Actor'?app.document.name:null;
  // The same element can survive a rename and a partial render.
  const current = observers.get(root);
  if (current) current.actorName = actorName;
  translateRoot(root,{actorName});
  if (!current) {
    const state = {actorName};
    // Most V20 sheet updates rebuild only a small area (blood buff, status,
    // quick actions). Translating the entire multi-page sheet on every
    // MutationObserver notification caused long stalls with Blood Buff.
    let scheduled=false;
    const pending=new Set();
    const observer=new MutationObserver(mutations=>{
      for(const mutation of mutations){
        if(mutation.type==='characterData') {
          if(mutation.target.parentElement) pending.add(mutation.target.parentElement);
        } else for(const node of mutation.addedNodes) {
          if(node.nodeType===1) pending.add(node);
          else if(node.nodeType===3 && node.parentElement) pending.add(node.parentElement);
        }
      }
      if(!pending.size||scheduled)return;
      scheduled=true;
      requestAnimationFrame(()=>{
        scheduled=false;
        const {actorName} = state;
        const targets=[...pending].filter(el=>el?.isConnected && root.contains(el));
        pending.clear();
        // Avoid walking a parent and its child twice. At many roots, one
        // traversal is cheaper, e.g. a complete sheet tab refresh.
        if(targets.length>28) {translateRoot(root,{actorName});return;}
        for(const el of targets) if(!targets.some(other=>other!==el&&other.contains(el)))
          translateRoot(el,{actorName});
      });
    });
    observer.observe(root,{subtree:true,childList:true,characterData:true});observers.set(root,state);
  }
}
function restoreItemKeys(doc,changes) {
  if(changes.name)changes.name=displayName(changes.name);
  for(const [key,value] of Object.entries(changes)) if(/system\.(powers|levels)\..*\.name$/.test(key))changes[key]=displayName(value);
  for(const type of ['powers','levels']) for(const power of Object.values(changes.system?.[type]||{})) if(power.name)power.name=displayName(power.name);
}
Hooks.on('preUpdateItem',restoreItemKeys);
Hooks.on('preCreateItem',(doc,data)=>{if(data.name)doc.updateSource({name:displayName(data.name)});});
Hooks.on('renderApplication',localizeApplication);
Hooks.on('renderApplicationV2',localizeApplication);
Hooks.on('renderChatMessageHTML',(message,html)=>{
  const root=html?.querySelectorAll?html:html?.[0];
  if(root?.querySelector('.vtm-roll,.vtm-combat-card,.vtm-damage-card')) translateRoot(root,{actorName:message.speaker?.alias});
});
Hooks.on('renderCompendiumDirectory',localizeApplication);
Hooks.on('renderSettingsConfig',localizeApplication);
Hooks.once('init',()=>{
  // Foundry 13 may create notifications after init; wait until the UI exists.
  const install = () => {
    for (const method of ['info','warn','error']) {
      const notifications = globalThis.ui?.notifications;
      if (typeof notifications?.[method] !== 'function') continue;
      const original = notifications[method].bind(notifications);
      notifications[method] = (message,...args) => original(translateText(message),...args);
    }
  };
  if (globalThis.ui?.notifications) install();
  else Hooks.once('ready', install);
});
