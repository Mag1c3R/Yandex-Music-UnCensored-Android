'use strict';
// The renderer bundle serializes these functions. They run in an Electron
// private isolated world, alongside v0.4.8 content scripts.
function attachPrivateStyles(root,css){
  try{
    if(root&&'adoptedStyleSheets' in root&&typeof CSSStyleSheet==='function'){
      const sheet=new CSSStyleSheet();sheet.replaceSync(css);
      root.adoptedStyleSheets=[...root.adoptedStyleSheets,sheet];return;
    }
  }catch{}
  const style=document.createElement('style');style.textContent=css;root.append(style);
}
function makePopupNode(tree,svg=false){
  if(typeof tree==='string')return document.createTextNode(tree);
  const namespace=svg||tree.tag==='svg';
  const node=namespace?document.createElementNS('http://www.w3.org/2000/svg',tree.tag):document.createElement(tree.tag);
  for(const [key,value] of Object.entries(tree.attrs||{}))node.setAttribute(key==='viewbox'?'viewBox':key,value??'');
  for(const child of tree.children||[])node.append(makePopupNode(child,namespace));
  return node;
}
// The page sees a keyboard event from a closed shadow root as coming from
// its non-editable host, not the input. Stop bubbling at our own root, AFTER
// local handlers, without cancelling default typing, selection or shortcuts.
function installEditableKeyShield(root){
  const composing=new WeakSet();
  function editable(target){
    return !!target&&!target.disabled&&(target.isContentEditable===true||
      target.tagName==='TEXTAREA'||(target.tagName==='INPUT'&&
        ['text','search','email','password','tel','url','number'].includes(target.type)));
  }
  function stop(event){if(editable(event.target))event.stopPropagation()}
  for(const type of ['keydown','keypress','keyup'])root.addEventListener(type,stop,false);
  root.addEventListener('compositionstart',event=>{if(editable(event.target))composing.add(event.target)},true);
  root.addEventListener('compositionend',event=>{if(event.target)composing.delete(event.target)},true);
  return {isComposing:event=>event.isComposing===true||event.keyCode===229||
    event.key==='Process'||composing.has(event.target)};
}
module.exports={attachPrivateStyles,makePopupNode,installEditableKeyShield};
