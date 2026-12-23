import { Customer, Product, StoreData, TabId } from '@/types/store';
import { clothesAndMoney, clothesRecommendation, customerBrief, customerRoundup, findCustomer, isServiceShop, serviceHelp, serviceList, serviceOverview, serviceWorkload } from '@/lib/flow-service-brain';
import { resolveBusinessType } from '@/lib/business-runtime';
import { shopProfileBrief } from '@/lib/flow-shop-profile';
import { fuzzyIntent } from '@/lib/flow-fuzzy-intent';
import { inventoryIntelligence, storeHealthFigures } from '@/lib/manager-intel';
import { loadBrainMemory, resolveBrainAlias } from '@/lib/flow-brain-memory';
import { unitsCounter, packWord } from '@/lib/inventory-sale-math';

export type OperatingIntent = 'sell'|'restock'|'add_product'|'undo'|'store_overview'|'inventory'|'sales'|'profit'|'best_sellers'|'slow_products'|'pricing'|'customers'|'customer_lookup'|'shop_profile'|'expenses'|'finance'|'orders'|'improvement'|'why'|'recommendations'|'navigation'|'settings'|'product_lookup'|'help'|'unknown';
export interface ProductMatch { product: Product; score: number; matchedBy: 'exact'|'alias'|'word'|'fuzzy'|'learned'; }
export interface FlowLineItem { product: ProductMatch; quantity: number; }
export interface OperatingPlan {
  /** Set when the question was about one customer by name. */
  customer?: Customer; intent: OperatingIntent; confidence: number; items: FlowLineItem[]; product?: ProductMatch; quantity?: number; tab?: TabId; reason: string; }

const STOP = new Set(['the','a','an','my','me','please','product','products','item','items','store','stock','inventory','now','today','for','of','to','on','is','are','what','whats','show','tell','about','do','i','can','you','give','get','some','something','thing','things','with','and','or','in','at','from','this','that','how','much','many','does','did','was','were']);
function norm(v:string){return v.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/&/g,' and ').replace(/[^a-z0-9%₦]+/g,' ').trim().replace(/\s+/g,' ');}
// Single characters are dropped: norm() turns "How's" into "how s", and that
// bare "s" was matching the S in a name like "Lacasera S/M". With "how",
// "the" and "store" all stop words, "How's the store?" reduced to exactly
// ["s"], every() over one token was trivially true, and the question scored
// 0.97 against a soft drink. A one-letter token carries no identifying
// information either way, so it is worth nothing on both sides of a match.
function tokens(v:string){return norm(v).split(' ').filter(Boolean).filter(x=>x.length>1).filter(x=>!STOP.has(x));}
function distance(a:string,b:string){const aa=norm(a),bb=norm(b),prev=Array.from({length:bb.length+1},(_,i)=>i);for(let i=1;i<=aa.length;i++){const cur=[i];for(let j=1;j<=bb.length;j++)cur[j]=aa[i-1]===bb[j-1]?prev[j-1]:Math.min(prev[j-1]+1,prev[j]+1,cur[j-1]+1);for(let j=0;j<cur.length;j++)prev[j]=cur[j];}return prev[bb.length];}
function similarity(a:string,b:string){const aa=norm(a),bb=norm(b);if(!aa||!bb)return 0;if(aa===bb)return 1;if(aa.includes(bb)||bb.includes(aa))return .95;const ta=new Set(tokens(aa)),tb=new Set(tokens(bb));const overlap=[...ta].filter(x=>tb.has(x)).length;const union=new Set([...ta,...tb]).size||1;const fuzzy=1-distance(aa,bb)/Math.max(aa.length,bb.length);return Math.max(overlap/union*.94,fuzzy*.84);}
function aliases(p:Product){return[p.name,...(p.voiceAliases||[])].filter(Boolean);}

export function resolveProduct(store:StoreData,query:string):ProductMatch|null{
 const q=norm(query);if(!q)return null;
 const learned=resolveBrainAlias(store,q);if(learned)return{product:learned,score:1,matchedBy:'learned'};
 let best:ProductMatch|null=null;
 for(const p of store.products||[])for(const alias of aliases(p)){
  const n=norm(alias);if(n===q)return{product:p,score:1,matchedBy:alias===p.name?'exact':'alias'};
  const qt=tokens(q),nt=tokens(n);let score=similarity(q,n);
  if(qt.length&&qt.every(t=>nt.includes(t)))score=Math.max(score,.97);
  if(qt.length===1&&nt.some(t=>t.startsWith(qt[0])))score=Math.max(score,.9);
  if(!best||score>best.score)best={product:p,score,matchedBy:qt.every(t=>nt.includes(t))?'word':'fuzzy'};
 }
 return best&&best.score>=.70?best:null;
}
function cleanProductPhrase(s:string){return s.replace(/^\s*(?:please\s+)?(?:sell|sold|record\s+(?:a\s+)?sale|restock|receive|stock\s+up|add|buy|increase|reduce)\s*/i,'').replace(/^\s*(?:me|my|the)\s+/i,'').replace(/\b(?:qty|quantity|units?|stock)\s*[:=]?\s*\d+/ig,'').replace(/\b(?:at|for)\s+₦?[\d,]+/ig,'').trim();}
function extractQty(s:string){const patterns=[/^\s*(\d+(?:\.\d+)?)\s+(?:x\s*)?/i,/\bx\s*(\d+(?:\.\d+)?)\b/i,/\b(?:qty|quantity|units?|stock)\s*[:=]?\s*(\d+(?:\.\d+)?)\b/i,/\b(?:sell|sold|restock|receive|add|buy)\s+(?:me\s+)?(\d+(?:\.\d+)?)\b/i];for(const r of patterns){const m=s.match(r);if(m)return Math.max(1,Math.round(Number(m[1])));}return 1;}
function splitItems(text:string){const body=text.replace(/^\s*(?:please\s+)?(?:sell|sold|restock|receive|stock\s+up|add|buy)\s+/i,'').trim();return body.split(/\s*,\s*|\s+and\s+/i).map(x=>x.trim()).filter(Boolean);}
function parseItems(store:StoreData,text:string){const items:FlowLineItem[]=[];for(const part of splitItems(text)){const q=extractQty(part);const phrase=cleanProductPhrase(part).replace(/^\d+(?:\.\d+)?\s+(?:x\s*)?/i,'').trim();const match=resolveProduct(store,phrase);if(match&&match.score>=.76)items.push({product:match,quantity:q});}return items;}
function nav(text:string):TabId|undefined{const q=norm(text);if(!/^(open|go to|take me to|navigate to|switch to|show me)\b/.test(q))return undefined;const pairs:[string,TabId][]=[['dashboard','dashboard'],['home','dashboard'],['inventory','inventory'],['stock','inventory'],['products','inventory'],['sales','sales'],['sell','sales'],['history','history'],['expenses','expenses'],['settings','settings'],['orders','orders'],['customers','customers'],['suppliers','suppliers'],['goals','goals'],['staff','staff'],['cash drawer','cash-drawer'],['wishlist','wishlist']];return pairs.find(([w])=>q.includes(w))?.[1];}

export function understand(store:StoreData,raw:string,lastProduct?:Product|null,lastIntent?:OperatingIntent):OperatingPlan{
 const text=raw.trim(),q=norm(text);if(!q)return{intent:'unknown',confidence:0,items:[],reason:'empty input'};
 const tab=nav(text);if(tab)return{intent:'navigation',confidence:.99,items:[],tab,reason:'explicit navigation'};
 if(/^(undo|undo that|reverse that|cancel the last (sale|action)|take that back)$/i.test(q))return{intent:'undo',confidence:1,items:[],reason:'undo command'};
 if(/^(hi|hello|hey|good morning|good afternoon|good evening)\b/.test(q))return{intent:'store_overview',confidence:.98,items:[],reason:'greeting'};
 if(/\b(?:dark|light|system)\s+(?:theme|mode)\b|\b(?:turn|switch)\s+(?:on|off)\s+(?:voice|sound|notifications?)\b/.test(q))return{intent:'settings',confidence:.98,items:[],reason:'setting command'};
 // "the", "our" and "your" were not accepted here, only "my", so "How is the
 // store?" fell through this rule to product matching and survived only
 // because the fuzzy fallback caught it later at 0.9. The natural phrasing
 // now matches the rule it was written for.
 if(/\b(?:how\s?s|how is|tell me about|overview of|overview)\s+(?:(?:my|the|our|your)\s+)?(?:store|business|shop)\b|\b(?:my|the|our)\s+(?:store|business|shop)\b.*\b(?:doing|performance|health)\b/.test(q))return{intent:'store_overview',confidence:.99,items:[],reason:'store question'};
 // What Flow has worked out about this shop in particular.
 // Questions about clothes and money, in a laundry. Only questions: "Ada brought 3 clothes" is work to record.
 if(resolveBusinessType(store)==='laundry'&&/\b(?:how many|what percent(?:age)?|what share)\b.*\b(?:clothes|bundles?|people|customers)\b.*\b(?:came|come|coming|brought|bring|paid|pay|paying)\b|\bclothes and money\b|\bflow of (?:my|the|this) (?:shop|store|business)\b/.test(q))return{intent:'sales',confidence:.95,items:[],reason:'clothes and money'};
 if(/\b(?:what have you (?:learned|noticed)|what do you know about (?:my|the|this) (?:shop|store|business)|my patterns?|how does (?:my|this) (?:shop|store|business) (?:run|behave))\b/.test(q))return{intent:'shop_profile',confidence:.97,items:[],reason:'shop patterns'};
 // What the shop offers. A service shop has no "best sellers" to speak of
 // until it has sales, but it always knows what it does.
 if(/\b(?:what|which)\b.*\b(?:do i (?:offer|do)|services?|price list|charge for)\b|\bmy services?\b|\bservices? (?:list|i offer)\b/.test(q))return{intent:'best_sellers',confidence:.97,items:[],reason:'services offered'};
 // Somebody by name. Checked before the product matcher, because a customer
 // called "Peak" must not resolve to a tin of milk.
 {const asksAboutPerson=/\b(?:who is|whos|tell me about|how much does|does|has|when did|what about)\b/.test(q)||/\b(?:owe|owes|owing|debt|last (?:came|visit)|history)\b/.test(q);
  if(asksAboutPerson){const person=findCustomer(store,text);if(person)return{intent:'customer_lookup',confidence:.96,items:[],reason:'customer by name',customer:person};}}
 if(/\b(?:why|what caused|what is causing|reason)\b/.test(q))return{intent:'why',confidence:.97,items:[],reason:'reasoning question'};
 if(/\b(?:what should i|what do i need to|what needs to|what can i do|what would you recommend|how can i improve|what else should i)\b/.test(q))return{intent:'recommendations',confidence:.97,items:[],reason:'recommendation question'};
 if(/\b(?:what should i|what do i need to|which items should i|what needs to)\s+restock\b|\b(?:restock|buy)\b.*\b(?:recommend|suggest|need|list)\b/.test(q))return{intent:'inventory',confidence:.98,items:[],reason:'restock recommendation'};
 // norm() strips apostrophes, so "what's low" arrives as "what s low".
 if(/\b(?:low stock|running low|out of stock|sold out|inventory value|what is low|what s low)\b/.test(q))return{intent:'inventory',confidence:.98,items:[],reason:'inventory query'};
 if(/\b(?:best sellers?|top sellers?|what sells best)\b/.test(q))return{intent:'best_sellers',confidence:.98,items:[],reason:'best sellers query'};
 if(/\b(?:not selling|slow moving|dead stock|no sales)\b/.test(q))return{intent:'slow_products',confidence:.98,items:[],reason:'slow stock query'};
 if(/\b(?:profit|profitability|margin)\b/.test(q)){const p=resolveProduct(store,cleanProductPhrase(text));return{intent:'profit',confidence:p?.score||.94,items:[],product:p||undefined,reason:'profit query'};}
 if(/\b(?:revenue|sales|sold|selling)\b/.test(q)&&/\b(?:show|how|what|why|today|week|month|last|recent|performance)\b/.test(q)){const p=resolveProduct(store,cleanProductPhrase(text));return{intent:'sales',confidence:p?.score||.92,items:[],product:p||undefined,reason:'sales query'};}
 if(/\b(?:pricing|prices?|underpriced|overpriced|markup)\b/.test(q)&&!/\b(?:discount|off)\b/.test(q)){const p=resolveProduct(store,cleanProductPhrase(text));return{intent:'pricing',confidence:p?.score||.92,items:[],product:p||undefined,reason:'pricing query'};}
 if(/\b(?:customer|customers|buyers?|debt|debts|credit|payments?)\b/.test(q))return{intent:'customers',confidence:.93,items:[],reason:'customer query'};
 if(/\b(?:expense|expenses|spending)\b/.test(q))return{intent:'expenses',confidence:.95,items:[],reason:'expense query'};
 if(/\b(?:finance|financial|money|cash flow|cashflow|investment|investments|loan|loans|withdrawal|withdrawals|return on investment|roi)\b/.test(q))return{intent:'finance',confidence:.95,items:[],reason:'finance query'};
 if(/\b(?:order|orders|online order|customer order|customer orders|pending order|new order)\b/.test(q))return{intent:'orders',confidence:.95,items:[],reason:'order query'};
 const action=/^(?:please\s+)?(?:sell|sold|record\s+(?:a\s+)?sale)\b/i.test(text)?'sell':/^(?:please\s+)?(?:restock|receive|stock\s+up|add|increase|buy)\b/i.test(text)?'restock':null;
 if(action){const items=parseItems(store,text);return{intent:action,confidence:items.length?Math.min(.99,.82+items.length*.05):.55,items,product:items[0]?.product,quantity:items[0]?.quantity,reason:items.length>1?'batch operation':'single operation'};}
 if(/^(?:and|also|what about)\b/i.test(text)){const phrase=text.replace(/^(?:and|also|what about)\s*/i,'').trim();const match=resolveProduct(store,phrase.replace(/^\d+(?:\.\d+)?\s*/,'').trim());const qty=extractQty(phrase);if(match)return{intent:lastIntent==='restock'?'restock':lastIntent==='sell'?'sell':'product_lookup',confidence:.92,items:lastIntent==='restock'||lastIntent==='sell'?[{product:match,quantity:qty}]:[],product:match,quantity:qty,reason:'context follow-up'};if(lastProduct)return{intent:lastIntent==='restock'?'restock':lastIntent==='sell'?'sell':'product_lookup',confidence:.82,items:lastIntent==='restock'||lastIntent==='sell'?[{product:{product:lastProduct,score:1,matchedBy:'exact'},quantity:qty}]:[],product:{product:lastProduct,score:1,matchedBy:'exact'},quantity:qty,reason:'context follow-up'};}
 const direct=resolveProduct(store,text);if(direct&&direct.score>=.76)return{intent:'product_lookup',confidence:direct.score,items:[],product:direct,reason:'product match'};
 if(/\b(?:what can you do|help|commands?)\b/.test(q))return{intent:'help',confidence:.9,items:[],reason:'help'};
 // Everything above needs the words spelled correctly. Before giving up and
 // showing the help text -- by far the most common way a merchant is told
 // Flow did not understand them -- try to read what they meant.
 const guess=fuzzyIntent(text);
 if(guess)return{intent:guess.intent,confidence:Math.min(.9,guess.confidence),items:[],reason:`read "${guess.matched}" as "${guess.meant}"`};
 return{intent:'help',confidence:.6,items:[],reason:'no safe match'};
}

function recent(store:StoreData,days:number){const cut=Date.now()-days*86400000;return(store.sales||[]).filter(s=>new Date(s.date).getTime()>=cut);}
function money(n:number){return`₦${Math.round(n||0).toLocaleString()}`;}
/** Store Health said the way the card says it, from the very same figures. */
function healthLine(store:StoreData){const h=storeHealthFigures(store);if(h.health.learning)return "Store Health is still learning.";return`Store Health is **${h.score}/100** (${h.label}). Last 7 days: **${money(h.revenue)}** received, **${money(h.profit)}** profit after costs.`;}
export function storeAnalysis(store:StoreData){
 const products=(store.products||[]).filter(p=>!p.discontinued),s7=recent(store,7),s30=recent(store,30),threshold=store.managerSettings?.criticalStockThreshold??5;const units=new Map<string,number>(),rev=new Map<string,number>();
 const inUnits=unitsCounter(products);for(const s of s30){units.set(s.productId,(units.get(s.productId)||0)+inUnits(s));rev.set(s.productId,(rev.get(s.productId)||0)+s.total);}
 const out=products.filter(p=>!p.isService&&p.quantity<=0),low=products.filter(p=>!p.isService&&p.quantity>0&&p.quantity<=threshold),dead=products.filter(p=>!p.isService&&p.quantity>0&&!units.get(p.id)),underpriced=products.filter(p=>p.costPrice>0&&((p.sellingPrice-p.costPrice)/p.sellingPrice)<.12);
 const top=[...units.entries()].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([id,u])=>({product:products.find(p=>p.id===id)!,units:u,revenue:rev.get(id)||0})).filter(x=>x.product);
 const revenue7=s7.reduce((a,s)=>a+s.total,0),profit7=s7.reduce((a,s)=>a+s.profit,0),revenue30=s30.reduce((a,s)=>a+s.total,0),profit30=s30.reduce((a,s)=>a+s.profit,0);const expenses30=(store.expenses||[]).filter(e=>new Date(e.date).getTime()>=Date.now()-30*86400000).reduce((a,e)=>a+e.amount,0);const debt=(store.pendingPayments||[]).reduce((a,p)=>a+(p.balance||0),0);const stockValue=products.reduce((a,p)=>a+p.quantity*p.costPrice,0);
 const avgDaily30=revenue30/30;const avgDaily7=revenue7/7;const salesChange=avgDaily30?Math.round((avgDaily7-avgDaily30)/avgDaily30*100):0;
 return{products,out,low,dead,underpriced,top,revenue7,profit7,revenue30,profit30,expenses30,debt,stockValue,threshold,salesChange,avgDaily30};
}

export function responseFor(store:StoreData,plan:OperatingPlan){const a=storeAnalysis(store),product=plan.product?.product;
 switch(plan.intent){
 // A laundry has no inventory value and no products to restock; what it has
 // to account for is work in the shop, promised days and money owed.
 case 'shop_profile':return shopProfileBrief(store);
 case 'customer_lookup':return plan.customer?customerBrief(store,plan.customer):customerRoundup(store);
 case 'store_overview':if(isServiceShop(store))return`${healthLine(store)}\n\n${serviceOverview(store)}`;{const h=storeHealthFigures(store);if(h.health.learning)return "Store Health is still learning.";return`Store Health is **${h.score}/100** (${h.label}).\n\nRevenue (7 days): **${money(h.revenue)}**\nProfit (7 days, after costs): **${money(h.profit)}**\nInventory value: **${money(a.stockValue)}**\n${a.low.length+a.out.length?`⚠️ **${a.low.length+a.out.length} products** need restocking.`:'✅ Inventory looks stable.'}\n${a.salesChange>0?`📈 Sales pace is about **${a.salesChange}% higher** than your 30-day pace.`:a.salesChange<0?`📉 Sales pace is about **${Math.abs(a.salesChange)}% lower** than your 30-day pace.`:'Sales pace is stable.'}\n\n**Priority:** ${(()=>{const top=rankedRestocks(store)[0];return top?`restock ${top.product.name}`:a.underpriced.length?`review ${a.underpriced[0].name}'s price`:'keep monitoring sales and stock';})()}.`;}
 case 'inventory':if(isServiceShop(store))return serviceWorkload(store);{const list=[...a.out,...a.low].slice(0,8);return list.length?`Products needing stock attention:\n${list.map((p,i)=>`${i+1}. **${p.name}** — ${p.quantity} left`).join('\n')}\n\n${a.out.length?`🔴 ${a.out.length} out of stock.`:''}`:'Your active products are not currently below the low-stock threshold.';}
 case 'best_sellers':if(isServiceShop(store))return serviceList(store);return a.top.length?`Best sellers over the last 30 days:\n${a.top.map((x,i)=>`${i+1}. **${x.product.name}** — ${+x.units.toFixed(1)} ${packWord(x.product,x.units)} / ${money(x.revenue)}`).join('\n')}`:'I do not have enough sales history yet.';
 case 'slow_products':return a.dead.length?`These products have stock but no recorded sale in 30 days:\n${a.dead.slice(0,8).map(p=>`• **${p.name}** — ${p.quantity} left`).join('\n')}\n\nI would pause new buying until they move.`:'Nothing is completely idle right now.';
 case 'sales':if(!product&&resolveBusinessType(store)==='laundry')return clothesAndMoney(store);return product?`${product.name} sold **${+(a.top.find(x=>x.product.id===product.id)?.units||0).toFixed(1)} ${packWord(product,2)}** in the last 30 days.`:`Last 7 days: **${money(a.revenue7)} revenue** and **${money(a.profit7)} profit**. Last 30 days: **${money(a.revenue30)} revenue**.`;
 case 'profit':return product?`**${product.name}** sells for ${money(product.sellingPrice)} and costs ${money(product.costPrice)}. Gross profit is **${money(product.sellingPrice-product.costPrice)}** per unit (${product.sellingPrice?Math.round((product.sellingPrice-product.costPrice)/product.sellingPrice*100):0}% margin).`:`Last 7 days gross profit: **${money(a.profit7)}**.`;
 case 'pricing':return product?`**${product.name}** sells for ${money(product.sellingPrice)} with cost ${money(product.costPrice)}. Gross margin: **${product.sellingPrice?Math.round((product.sellingPrice-product.costPrice)/product.sellingPrice*100):0}%**.`:a.underpriced.length?`I found **${a.underpriced.length} thin-margin products**:\n${a.underpriced.slice(0,6).map(p=>`• ${p.name} — ${money(p.sellingPrice)} sell / ${money(p.costPrice)} cost`).join('\n')}`:'I do not see an obvious thin-margin pricing problem.';
 case 'customers':if(isServiceShop(store))return customerRoundup(store);return`You have **${store.customers?.length||0} customers** and about **${money(a.debt)}** in outstanding balances.`;
 case 'expenses':return`Expenses in the last 30 days: **${money(a.expenses30)}**.`;
 case 'finance':{const investments=(store.investments||[]).reduce((n,x)=>n+x.amount,0);const loans=(store.loans||[]).filter(x=>x.status==='active').reduce((n,x)=>n+x.amount,0);const withdrawals=(store.withdrawals||[]).reduce((n,x)=>n+x.amount,0);return`Here's your current financial picture:\n\nRevenue (30 days): **${money(a.revenue30)}**\nGross profit (30 days): **${money(a.profit30)}**\nExpenses (30 days): **${money(a.expenses30)}**\nOutstanding customer balances: **${money(a.debt)}**\nInventory at cost: **${money(a.stockValue)}**\nInvestments recorded: **${money(investments)}**\nActive loans: **${money(loans)}**\nWithdrawals recorded: **${money(withdrawals)}**`;}
 case 'orders':{const orders=(store as any).orders||[];const pending=orders.filter((o:any)=>!['completed','cancelled','rejected'].includes(String(o.status||'').toLowerCase()));return orders.length?`You have **${pending.length} active order${pending.length===1?'':'s'}** and **${orders.length} total recorded orders**.\n\n${pending.slice(0,5).map((o:any,i:number)=>`${i+1}. **${o.customerName||o.customer?.name||'Customer'}** — ${o.status||'pending'}${o.total!=null?` — ${money(Number(o.total))}`:''}`).join('\n')}`:"I don't see any orders recorded in this store yet.";}
 case 'why':return whyAnalysis(a);
 case 'recommendations':
 case 'improvement':return recommendations(store,a);
 case 'product_lookup':return product?`**${product.name}**\nStock: ${product.quantity}\nSelling: ${money(product.sellingPrice)}\nCost: ${money(product.costPrice)}\nGross profit: ${money(product.sellingPrice-product.costPrice)} per unit.`:'Tell me the product name and I will look it up.';
 case 'help':return serviceHelp(store);
 default:return'I can operate sales, stock, customers, settings and store analysis locally. Tell me what you want done.';
 }
}
function whyAnalysis(a:ReturnType<typeof storeAnalysis>){const reasons:string[]=[];if(a.salesChange<0)reasons.push(`Sales pace is **${Math.abs(a.salesChange)}% lower** than your 30-day pace.`);if(a.out.length)reasons.push(`**${a.out.length} products are out of stock**, which can directly block sales.`);if(a.low.length)reasons.push(`**${a.low.length} more products are running low**, increasing the chance of missed sales.`);if(a.underpriced.length)reasons.push(`**${a.underpriced.length} products have margins below 12%**, so revenue may not be turning into enough profit.`);if(a.expenses30>a.profit30*.5&&a.expenses30>0)reasons.push(`Expenses are **${money(a.expenses30)}** in the last 30 days and are consuming a large share of gross profit.`);if(!reasons.length)return`I don't see a strong problem signal yet. Sales, stock and margins look reasonably stable from the data available.`;return`I found ${reasons.length} likely reason${reasons.length===1?'':'s'}:\n\n${reasons.slice(0,5).map((r,i)=>`${i+1}. ${r}`).join('\n')}`;}
/**
 * What Flow answers when asked what to do next.
 *
 * This used to read `a.out.slice(0,3)` — the first three out-of-stock products
 * in array order. Order in that array is the order they were added to the
 * shop, which has nothing to do with urgency, so Flow could name one product
 * as the priority while the Manager screen named another. Both were reading
 * the same records; only one of them was ranking.
 *
 * inventoryIntelligence is that ranking: sorted by the profit lost for each
 * day a product is unavailable, and excluding anything with no sale in the
 * last sixty days, so a line that sold once last quarter is no longer called
 * urgent just because the shelf is empty.
 */
function rankedRestocks(store:StoreData){
 return inventoryIntelligence(store).filter(f=>f.worthRestocking&&f.restockQty>0);
}

function recommendations(store:StoreData,a:ReturnType<typeof storeAnalysis>){const items:string[]=[];const paidFirst=clothesRecommendation(store);if(paidFirst)items.push(paidFirst);for(const f of rankedRestocks(store).slice(0,3))items.push(f.product.quantity<=0?`Restock **${f.product.name}** — sold out, and it was earning about ${money(f.dailyProfitAtRisk)} a day.`:`Restock **${f.product.name}** — about ${Math.max(0,Math.floor(f.daysLeft))} days left.`);a.underpriced.slice(0,2).forEach(p=>items.push(`Review **${p.name}** — margin is only ${p.sellingPrice?Math.round((p.sellingPrice-p.costPrice)/p.sellingPrice*100):0}%.`));a.dead.slice(0,2).forEach(p=>items.push(`Reduce buying **${p.name}** — ${p.quantity} units have not sold in 30 days.`));if(a.debt>0)items.push(`Collect outstanding customer balances — about **${money(a.debt)}** is due.`);if(a.expenses30>a.profit30*.5&&a.expenses30>0)items.push(`Review expenses — **${money(a.expenses30)}** recorded in the last 30 days.`);if(!items.length)return`Nothing urgent from what I can see. Keep an eye on stock, margins and sales.`;return`${items.slice(0,4).map((x,i)=>`${i+1}. ${x}`).join('\n')}`;}
export function aliasSuggestion(store:StoreData,query:string){const match=resolveProduct(store,query);if(!match||match.score>=.9)return null;return`I think you mean **${match.product.name}**. Is that right?`;}
export function flowBrainSnapshot(store:StoreData){const memory=loadBrainMemory(store);const analysis=storeAnalysis(store);return {memory,analysis,priorities:recommendations(store,analysis)};}
