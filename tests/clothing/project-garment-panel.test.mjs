import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {addGarment,createWardrobe} from '../../src/clothing/wardrobe.js'
import {templateOptions} from './project-geometry-fixture.mjs'

test('the whole surface garment exposes Fit and a working Studio base selector',async t=>{
  const hooks=registerHooks({load(url,ctx,next){
    return url.endsWith('.css')?{shortCircuit:true,format:'module',source:''}:next(url,ctx)
  }})
  t.after(()=>hooks.deregister())
  const {clothingPanel}=await import('../../src/clothing/panel.js')
  class Element{
    children=[];dataset={};attrs={};style={}
    classList={add(){},toggle(){}}
    addEventListener(){}
    append(...nodes){this.children.push(...nodes)}
    appendChild(node){this.append(node)}
    add(option){this.append(option)}
    setAttribute(key,value){this.attrs[key]=value}
    getAttribute(key){return this.attrs[key]}
    get textContent(){return this.children.map(c=>c.textContent??c).join('')}
    find(label){
      if(this.attrs['aria-label']===label)return this
      return this.children.map(c=>c.find?.(label)).find(Boolean)
    }
  }
  const el=()=>new Element()
  globalThis.document={createElement:el,createElementNS:el}
  globalThis.Option=class{constructor(label,value){this.textContent=label;this.value=value}}
  t.after(()=>{delete globalThis.document;delete globalThis.Option})
  const wardrobe=createWardrobe()
  const item=addGarment(wardrobe,'projectGarment',templateOptions('projectGarment'))
  const ctx={s:{wardrobe,look:{shade:'studio'}},open:new Map(),clothing:{section:'Fit'},watch(){},
    edit(fn,phase,options){
      assert.equal(phase,'commit')
      assert.equal(options.panel,true)
      fn(ctx.s)
    }}
  const panel=clothingPanel(ctx,null)
  const tabs=panel.find('Garment properties')
  assert.ok(tabs)
  assert.equal(tabs.children.find(b=>b.dataset.id==='Fit').getAttribute('aria-pressed'),'true')
  assert.match(panel.textContent,/follows the fitted body surface/)
  const base=panel.find('Replace Studio base')
  assert.equal(base.value,'none')
  base.value='both'
  base.onchange()
  assert.equal(item.baseCoverage,'both')
  assert.equal(clothingPanel(ctx,null).find('Replace Studio base').value,'both')
  // Exercise the actual Featured Look card, not only the lower-level wardrobe mutation.
  // Install a synthetic live marker directly while the linked archive reader remains gated.
  const {featuredLooks} = await import('../../src/clothing/library.js')
  /** @type {unknown} */
  const child = addGarment(wardrobe, 'projectProp', templateOptions('projectProp'))
  /** @type {unknown} */
  const owner = item
  assert.ok(typeof child === 'object' && child !== null && typeof owner === 'object' && owner !== null && 'id' in owner && typeof owner.id === 'string')
  Object.assign(child, {surfaceAttachment: {owner: owner.id}})
  const state = {wardrobe, look: {clothing: true, shade: 'studio'}, hairHistoryId: 'synthetic'}
  const pending = {s: globalThis.structuredClone(state)}
  const before = globalThis.structuredClone(state)
  const calls = {confirm: 0, remember: 0, edit: 0, clear: 0, errors: /** @type {string[]} */ ([])}
  /** @type {() => void} */
  let choose = () => {assert.fail('Missing Featured Look card')}
  const library = {
    s: state, pending, runtime: {root: null},
    clothing: {
      /** @param {unknown} card - Actual existing UI card. */
      prepareCard(card) {
        if (card instanceof Element && card.getAttribute('aria-label') === 'Wear outfit · Midnight') {
          /** @type {unknown} */
          const action = Reflect.get(card, 'onclick')
          assert.ok(typeof action === 'function')
          choose = () => { Reflect.apply(action, card, []) }
        }
        return card
      },
      confirmReplace: () => {calls.confirm += 1; return true},
      committed: () => {calls.remember += 1; throw new Error('Should not save a refused outfit')},
      clearTests: () => {calls.clear += 1; return () => undefined},
      showOutfit: () => {assert.fail('Should not display a refused outfit')}
    },
    edit: () => {calls.edit += 1},
    notify: () => undefined,
    /** @param {unknown} error - Native refusal. */
    error(error) {calls.errors.push(String(error))}
  }
  featuredLooks(library)
  choose()
  assert.deepEqual([calls.confirm, calls.remember, calls.edit, calls.clear, calls.errors.length], [1, 0, 0, 0, 1])
  assert.match(calls.errors.at(0) ?? '', /Unbind/u)
  assert.equal(library.pending, pending)
  assert.deepEqual(state, before)
})
