import { serviceSpeed, topCustomers } from '@/lib/manager-intel/service-figures';
import { collectionTime } from '@/lib/laundry-handover-report';
import { reconcileClothes } from '@/lib/clothes-reconciliation';
import { repeatWorkCost } from '@/lib/repeat-work-cost';
import { queueLaundryIssue, type LaundryIssue } from '@/lib/laundry-issues';
import { sumCharges } from '@/lib/laundry-charges';
import PendingPayments from '@/components/PendingPayments';
import { getPendingSummary } from '@/lib/store-data';
import { payByDue } from '@/lib/cost-plan';
import { getRepaymentInsights } from '@/lib/manager-intel/repayments';
import { orderToLaundryRecord } from '@/lib/shop-laundry';
import { debtAges, monthlyPieceProfit, workInProgress } from '@/lib/laundry-analysis-details';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import BusinessAnalytics from '@/components/analytics/BusinessAnalytics';
import MostActivePeriodsCard from '@/components/manager/MostActivePeriodsCard';
import PeriodCompare from '@/components/laundry/PeriodCompare';
import { periodReport, periodStart } from '@/lib/period-report';
import type { StoreData } from '@/types/store';
const { records } = vi.hoisted(() => ({ records: [] as any[] }));
vi.mock('@/lib/shop-laundry', async orig => ({...await orig<typeof import('@/lib/shop-laundry')>(),shopLaundryRecords:()=>records}));
vi.mock('@/components/laundry/LaundryFlowCard',()=>({default:()=>null}));
const now = new Date('2026-12-10T12:00:00');
const order=(id:string,customer:string,date:string)=>({clientRef:id,customerId:customer,customerName:customer,createdAt:date,total:1000,pieceCount:1,workflowStage:'received',serviceName:'Laundry',garments:[]});
function shop() {
  return { id:'test',storeType:'laundry',businessType:'laundry',accessCode:'PERIODTEST',sales:[
    {date:'2026-12-10T10:00:00',total:1000},{date:'2026-12-10T18:00:00',total:9000}
  ],customers:[],expenses:[],products:[],pendingPayments:[]} as unknown as StoreData;
}
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(now);localStorage.clear();records.length=0;});
afterEach(()=>{cleanup();vi.useRealTimers();});
it('counts the collection event in its own week and excludes later orders and payments',()=>{
  records.push({...order('old','A','2026-12-04T12:00:00'),workflowStage:'collected',
    stageHistory:[{stage:'collected',at:'2026-12-08T12:00:00'}]},order('future','B','2026-12-10T18:00:00'));
  const report=periodReport(shop(),records,'week',periodStart('week',+now),+now);
  expect(report).toMatchObject({collected:1,bundles:0,received:1000});
  expect(report.parts.reduce((sum,p)=>sum+p.received,0)).toBe(1000);
});
it('counts only people who returned during the selected week, once each',()=>{
  records.push(order('a1','Ada','2026-12-02'),order('a2','Ada','2026-12-08'),order('a3','Ada','2026-12-09'),
    order('b1','Ben','2026-12-01'),order('b2','Ben','2026-12-03'),order('b3','Ben','2026-12-10T18:00:00'));
  render(<BusinessAnalytics store={shop()} />);
  fireEvent.click(screen.getByRole('button',{name:'This week'}));
  expect(screen.getByText('Came back again').previousElementSibling?.textContent).toBe('1');
  expect(screen.getByText('Handed back').previousElementSibling?.textContent).toBe('0');
  expect(screen.getAllByText('Money received').find(el=>el.previousElementSibling?.textContent==='₦1,000')?.previousElementSibling?.textContent).toBe('₦1,000');
});
it('advances the current week at midnight and keeps a selected historical week on resume',()=>{
  vi.setSystemTime(new Date('2026-12-13T23:59:59'));
  records.push(order('old','Ada','2026-11-15T12:00:00'));
  render(<PeriodCompare store={shop()} />);
  const select=screen.getByRole('combobox',{name:'Pick a week'}) as HTMLSelectElement;
  const sundayWeek=select.selectedOptions[0].textContent;
  act(()=>vi.advanceTimersByTime(1000));
  expect(select.selectedOptions[0].textContent).not.toBe(sundayWeek);
  fireEvent.change(select,{target:{value:'2'}});
  const chosen=select.selectedOptions[0].textContent;
  vi.setSystemTime(new Date('2026-12-21T12:00:00'));
  fireEvent.focus(window);
  expect(select.selectedOptions[0].textContent).toBe(chosen);
});

it('ranks six afternoon drop-offs above one expensive morning drop-off, including unknown payments', () => {
  records.push(order('early','Ada','2026-12-08T08:05:00'), ...Array.from({ length:6 },(_,i) => order('late'+i,'Customer '+i,'2026-12-08T16:10:00')));
  records[0].total=20000;
  const store=shop();
  store.pendingPayments=[{id:'laundry-late0', paid:400,balance:600} as any];
  render(<MostActivePeriodsCard store={store}/>);
  expect(screen.getByText('Busiest').textContent).toMatch(/4:00 PM.*6 bundles/);
  expect(document.querySelector('[data-slot-detail]')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:/4:00 PM: 6 bundles/}));
  expect(document.querySelector('[data-slot-detail]')?.textContent).toContain('Payment unknown · ₦5,000');
  expect(document.querySelector('[data-slot-detail]')?.textContent).toContain('₦600');
  fireEvent.click(screen.getByRole('button',{name:/8:00 AM: 1 bundle/}));
  expect(document.querySelector('[data-slot-detail]')?.textContent).toContain('Payment unknown · ₦20,000');
  fireEvent.click(screen.getByRole('button',{name:'Close'}));
  expect(document.querySelector('[data-slot-detail]')).toBeNull();
});
it('uses the selected calendar period for deadlines, first visits and the detail sheet', () => {
  records.push(...['2026-12-02','2026-12-08'].map((d,i) => ({...order('order'+i,'Customer '+i,d+'T09:00:00'),
    workflowStage:'ready', stageUpdatedAt:d+'T15:00:00',promisedFor:d+(i ? 'T14:00:00':'T16:00:00')})));
  render(<BusinessAnalytics store={shop()}/>);
  fireEvent.click(screen.getByRole('button',{name:'This month'}));
  expect(screen.getByText('Ready on time').previousElementSibling?.textContent).toBe('50%');
  expect(screen.getByText('New customers').previousElementSibling?.textContent).toBe('2');
  fireEvent.click(screen.getByRole('button',{name:'This week'}));
  expect(screen.getByText('Ready on time').previousElementSibling?.textContent).toBe('0%');
  expect(screen.getByText('New customers').previousElementSibling?.textContent).toBe('1');
  fireEvent.click(screen.getByText('Ready on time'));
  expect(screen.getByText('0 on time · 1 late')).toBeTruthy();
});

it('shows only the one prepaid duvet left on shelf B2 after a retried pickup', () => {
  const visit = { id:'v1', at:'2026-12-09T11:00:00', lines:[{ garment:'Duvet', quantity:1 }] };
  const ready = { ...order('a','Ada','2026-12-08'), tagCode:'A104', shelfLocation:'B2', workflowStage:'ready',
    pieceCount:2, garments:[{ garmentType:'Duvet', quantity:2 }], pickups:[visit,visit] };
  records.push(ready, {...ready,clientRef:'b', fulfillment:'delivery'}, {...ready,clientRef:'c',workflowStage:'washing'},
    {...ready,clientRef:'d',pickups:[visit,{...visit,id:'v2'}]});
  const store=shop();
  store.pendingPayments=[{id:'laundry-a',balance:0,paid:1000} as any];
  render(<BusinessAnalytics store={store}/>);
  const button=screen.getByRole('button',{name:/Waiting to be collected/});
  expect(button.textContent).toContain('1 piece');
  expect(button.textContent).toContain('₦0');
  fireEvent.click(button);
  expect(screen.getByText('Shelf B2')).toBeTruthy();
  expect(screen.getByText('Already collected · 1')).toBeTruthy();
  expect(screen.getByText('Still here · 1')).toBeTruthy();
  expect(screen.getByText('Order balance · ₦0')).toBeTruthy();
});
it('says what waits for pickup on one short row, and fills the row of a last box left alone', () => {
  records.push({ ...order('a','Ada','2026-12-08'), workflowStage:'ready', pieceCount:3 });
  const store=shop();
  store.pendingPayments=[{id:'laundry-a',balance:600,paid:400} as any];
  render(<BusinessAnalytics store={store}/>);
  const waiting=screen.getByRole('button',{name:/Waiting to be collected/});
  expect(waiting.textContent).toBe('Waiting to be collectedReady for pickup now · ₦600 to pay on ready clothes3 pieces');
  const boxes=[...waiting.parentElement!.children];
  const narrow=boxes.filter(box => box !== waiting);
  expect(narrow.length % 2).toBe(1);
  expect(narrow.filter(box => box.className.includes('col-span-2'))).toEqual([boxes[boxes.length-1]]);
});
it('counts people served once across visits, excluding saved contacts without orders', () => {
  records.push(order('a','Ada','2026-12-01'), order('b','Ada','2026-12-09'));
  const store=shop();
  store.customers=[{id:'Ada'},{id:'Ben'}] as any;
  render(<BusinessAnalytics store={store}/>);
  fireEvent.click(screen.getByRole('button',{name:'Lifetime'}));
  expect(screen.getByText('Customers served').previousElementSibling?.textContent).toBe('1');
});
it('keeps declined, cancelled and pending requests out of the accepted average and its detail', () => {
  const store={...shop(),orders:['Accepted','Rejected','Cancelled','Pending'].map((status,i)=>({
    id:String(i), status, customer_id:String(i), created_at:'2026-12-08T12:00:00', total:i ? 10000 : 2000
  }))};
  render(<BusinessAnalytics store={store}/>);
  expect(screen.getByText('Customers served').previousElementSibling?.textContent).toBe('1');
  expect(screen.getByText('Average job').previousElementSibling?.textContent).toBe('₦2,000');
  fireEvent.click(screen.getByText('Average job'));
  expect(document.querySelector('[data-average-job]')?.textContent).toContain('₦2,000');
});

it('separates overdue work from late finishes and names only the recorded ready worker', () => {
  records.push({...order('a','Ada','2026-12-01'),tagCode:'A104',promisedFor:'2026-12-10T10:00:00'},
    {...order('b','Sam','2026-12-09'),tagCode:'B207',promisedFor:'2026-12-10T09:00:00',workflowStage:'collected',
      stageHistory:[{stage:'ready',at:'2026-12-10T10:00:00',by:'Joy'},{stage:'collected',at:'2026-12-10T11:00:00',by:'Ben'}]},
    {...order('c','Old','2026-12-01'),workflowStage:'ready',stageUpdatedAt:'2026-12-03',promisedFor:'2026-12-02'});
  render(<BusinessAnalytics store={shop()}/>);
  fireEvent.click(screen.getByRole('button',{name:'This week'}));
  fireEvent.click(screen.getByText('Ready on time'));
  expect(screen.getByText('A104 · Ada').parentElement?.textContent).toContain('2 hours late');
  expect(screen.getByText('B207 · Sam').parentElement?.textContent).toContain('Marked ready by Joy');
  expect(screen.queryByText('c · Old')).toBeNull();
});

it('ages remaining balances by payment day, keeping held work and paid invoices out', () => {
  const store=shop();
  records.push(order('held','Held','2026-12-01'),{...order('old','Old','2026-12-01'),workflowStage:'collected'});
  store.pendingPayments=['2026-12-03','2026-12-02','2026-11-10','2026-11-09','2026-12-10',undefined].map((payBy,i)=>({
    id:i===5?'laundry-old':'p'+i,customerName:'Person '+i,payBy,dueDate:'2026-11-01',balance:1000,paid:500,total:1500,status:'pending',events:[]
  })) as any;
  store.pendingPayments.push({...store.pendingPayments[0],id:'laundry-held',balance:700},
    {...store.pendingPayments[0],id:'paid',status:'paid'});
  render(<BusinessAnalytics store={store}/>);
  fireEvent.click(screen.getByText('Money owed'));
  expect(screen.getByText('₦6,000',{selector:'strong'})).toBeTruthy();
  expect(screen.getByText(/₦700 due on collection/)).toBeTruthy();
  const rows=Array.from(document.querySelectorAll('details')).filter(el=>el.querySelector('summary')?.textContent?.includes('₦'));
  expect(rows.map(el=>el.querySelector('summary strong')?.textContent)).toEqual(['₦1,000','₦2,000','₦1,000','₦1,000','₦1,000']);
  fireEvent.click(rows[4].querySelector('summary')!);
  expect(rows[4].textContent).toContain('Person 5');
});

it.each([[15000,'₦350'],[55000,'−₦50']])('traces this month’s profit including %i in costs', (amount,expected) => {
  const store=shop();
  records.push({...order('a','Ada','2026-12-02'),serviceName:'Iron only',pieceCount:100,total:50000},
    order('old','Ben','2026-11-30'),order('future','Joy','2026-12-11'));
  store.expenses=[{id:'u',date:'2026-12-03',category:'Utilities',amount,note:'Light'} as any];
  render(<BusinessAnalytics store={store}/>);
  fireEvent.click(screen.getByText('Profit per piece'));
  expect(screen.getByText('This month · '+expected+' estimated')).toBeTruthy();
  expect(screen.getByText(/÷ 100/).textContent).toContain(expected+' per piece');
});

it('does not turn a soap guess alone into profit', () => {
  records.push({...order('a','Ada','2026-12-02'),pieceCount:100,total:50000});
  render(<BusinessAnalytics store={shop()}/>);
  fireEvent.click(screen.getByText('Profit per piece'));
  expect(screen.getByText(/Record running costs/)).toBeTruthy();
});

it('uses one agreed payment day across debt, reminders, scores and Analysis', () => {
  const store = shop();
  records.push(order('held','Held','2026-12-01'));
  const bill = (name:string, payBy?:string) => ({
    id:'laundry-'+name,customerName:name,status:'pending' as const,total:2000,balance:1000,paid:1000,
    createdAt:'2026-12-01',payBy,dueDate:'2026-12-02',events:[],items:[]
  });
  store.pendingPayments = [bill('Ada','2026-12-08'),bill('Sam','2026-12-10'),bill('Joy'),
    bill('held','2026-12-09'),{...bill('paid','2026-12-09'),status:'paid',paid:2000,balance:0,
      events:[{date:'2026-12-09T23:59:00',amount:2000}]}] as StoreData['pendingPayments'];
  expect(getPendingSummary(store).overdue.map(p=>p.customerName)).toEqual(['Ada']);
  expect(debtAges(store,records,+now).groups.map(g=>g.total)).toEqual([1000,0,0,1000,1000]);
  expect(payByDue(store,+now).map(x=>x.name)).toEqual(['Ada','Sam']);
  const insights = getRepaymentInsights(store).customers;
  expect(insights.find(c=>c.customerName==='paid')?.onTimeRate).toBe(100);
  expect(insights.filter(c=>c.paymentOverdue).map(c=>c.customerName)).toEqual(['Ada']);
  render(<PendingPayments store={store} onUpdate={()=>{}}/>);
  expect(screen.getByText('2 days overdue')).toBeTruthy();
  expect(screen.getByText('Pay today')).toBeTruthy();
  expect(screen.getByText('No payment date')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Overdue'}));
  expect(screen.queryByText('Joy')).toBeNull();
  expect(screen.getByText('Ada')).toBeTruthy();
  vi.setSystemTime(new Date('2026-12-11T00:01:00'));
  fireEvent.focus(window);
  expect(screen.getByText('1 day overdue')).toBeTruthy();
});

it('opens current stage rows with remaining pieces, using the last move and no invented times', () => {
  const visit = {id:'one',at:'2026-12-09',lines:[{garment:'shirt',quantity:2}]};
  records.push({...order('a','Ada','2026-12-01'),tagCode:'A104',pieceCount:6,pickups:[visit,visit],
    workflowStage:'ironing',stageUpdatedAt:'2026-12-10T11:45:00',stageHistory:[{stage:'ironing',at:'2026-12-08'},{stage:'ironing',at:'2026-12-10T09:00:00'}]},
    {...order('b','Sam','2026-12-09'),pieceCount:2,workflowStage:'ironing',stageUpdatedAt:'2026-12-10T11:00:00'},
    {...order('c','Joy','2026-12-09'),workflowStage:'drying'},
    {...order('d','Ben','2026-12-09'),workflowStage:'ready'},
    {...order('e','Tim','2026-12-09'),workflowStage:'collected'},order('future','Jo','2026-12-11'));
  expect(workInProgress(records,+now).total).toBe(7);
  render(<BusinessAnalytics store={shop()}/>);
  fireEvent.click(screen.getByText('Ready on time'));
  expect(screen.getByText('Right now · 7 pieces')).toBeTruthy();
  expect(screen.getByText('Drying').parentElement?.textContent).toContain('Time unknown');
  const summary=screen.getByText('Ironing').closest('summary')!;
  expect(summary.textContent).toContain('Longest 3h');
  fireEvent.click(summary);
  expect(summary.closest('details')?.open).toBe(true);
  expect(summary.closest('details')?.textContent).toContain('A104 · Ada4 pieces3h');
});

it('allocates soap, power and labour to services and keeps rent off each piece', () => {
  const store=shop();
  records.push(...['Full service','Wash only','Iron only'].map((serviceName,i)=>({
    ...order('s'+i,'Ada','2026-12-02'),serviceName,pieceCount:10,total:[10000,5000,2000][i]
  })),order('old','Old','2026-11-30'),order('future','Later','2026-12-11'));
  store.expenses=[{id:'u',date:'2026-12-03',category:'Utilities',amount:4000,note:'Light'},
    {id:'r',date:'2026-12-01',category:'Rent',amount:3000,note:'Rent'}] as any;
  store.pieceWork=[{clientRef:'s2',approved:true,amount:500,readyAt:'2026-12-02',at:'2026-11-30'} as any];
  const data=monthlyPieceProfit(store,records,+now);
  expect(data.total).toBe(8100);
  expect(data.byService?.map(r=>[r.name,r.cost,r.profit])).toEqual([
    ['Full service',2300,7700],['Wash only',1300,3700],['Iron only',1500,500]]);
  render(<BusinessAnalytics store={store}/>);
  fireEvent.click(screen.getByText('Profit per piece'));
  const iron=screen.getByText('Iron only ›').closest('summary')!;
  fireEvent.click(iron);
  expect(iron.textContent).toContain('₦500');
  expect(iron.closest('details')?.textContent).not.toContain('Fixed costs');
  expect(iron.closest('details')?.textContent).toContain('piece-work pay · ₦500');
  expect(iron.closest('details')?.textContent).not.toContain('soap');
  store.expenses[1].amount=3001;
  const rounded=monthlyPieceProfit(store,records,+now);
  expect(rounded.byService?.reduce((n,r)=>n+r.profit,0)).toBe(rounded.value-rounded.variable);
  expect(rounded.profit).toBe(rounded.value-rounded.variable-rounded.fixed);
});

it('does not use a cloud order edit as the start of drying', () => {
  const cloud = orderToLaundryRecord({id:'edit',workflow_stage:'drying',created_at:'2026-12-08',
    updated_at:'2026-12-10T11:50:00',order_items:[{item_name:'Shirt',quantity:1}]}, 'PERIODTEST');
  const drying = workInProgress([cloud],+now).groups[0];
  expect(drying.id).toBe('drying');
  expect(drying.rows[0].minutes).toBeNull();
});

it('reconciles opening stock, partial collections, retries and dispatch across weeks', () => {
  const from=periodStart('week',+now);
  const visit={id:'a',at:'2026-12-05',lines:[{garment:'Shirt',quantity:2}]};
  records.push({...order('old','Ada','2026-12-04'),pieceCount:6,pickups:[visit,visit,{...visit,id:'b',at:'2026-12-07T10:00:00'}]},
    {...order('run','Sam','2026-12-07T12:00:00'),pieceCount:3,fulfillment:'delivery',workflowStage:'collected',
      runEvents:[{status:'out_for_delivery',at:'2026-12-08'},{status:'delivered',at:'2026-12-09'}]},
    {...order('waiting','Joy','2026-12-08'),fulfillment:'pickup',runStatus:'awaiting_pickup'},
    {...order('in','Ben','2026-12-01'),fulfillment:'pickup',runEvents:[{status:'picked_up',at:'2026-12-09'}]});
  expect(reconcileClothes(records,from,+now)).toMatchObject({opening:4,received:4,handed:2,dispatched:3,expected:3,uncertain:[]});
  const original=JSON.stringify(records);
  render(<PeriodCompare store={shop()}/>);
  fireEvent.click(screen.getByText('Clothes in the shop'));
  const input=screen.getByLabelText('Physical count');
  for(const [value,label] of [['2','1 short'],['3','Matches'],['4','1 extra'],['0','3 short']]){
    fireEvent.change(input,{target:{value}});
    expect(screen.getByText(label)).toBeTruthy();
  }
  fireEvent.change(screen.getByRole('combobox',{name:'Pick a week'}),{target:{value:'1'}});
  expect(screen.queryByLabelText('Physical count')).toBeNull();
  expect(JSON.stringify(records)).toBe(original);
});

it('flags incomplete movement records instead of reporting a stock shortage',()=>{
  records.push({...order('old','Ada','2026-12-01'),workflowStage:'collected',stageTimeFromOrderEdit:true,stageUpdatedAt:'2026-12-09'},
    {...order('missing','Sam','2026-12-08'),pieceCount:0});
  render(<PeriodCompare store={shop()}/>);
  fireEvent.click(screen.getByText('Clothes in the shop'));
  expect(screen.getByText('Check records')).toBeTruthy();
  expect(screen.getByText('old · Ada')).toBeTruthy();
  expect(screen.queryByLabelText('Physical count')).toBeNull();
});

it('separates both fees from service profit while keeping invoice and payment totals intact',()=>{
  const store=shop();
  records.push({...order('a','Ada','2026-12-08'),total:11000,pieceCount:10,fulfillment:'pickup',deliveryFee:1000},
    {...order('b','Sam','2026-12-09'),total:42000,pieceCount:40,fulfillment:'delivery',deliveryFee:2000});
  store.expenses=[{id:'e',category:'Utilities',note:'Light',amount:1000,date:'2026-12-09'} as any];
  store.pendingPayments=records.map(r=>({id:'laundry-'+r.clientRef,balance:0,paid:r.total,total:r.total})) as any;
  expect(sumCharges(records)).toMatchObject({total:53000,laundry:50000,pickup:1000,delivery:2000});
  const report=periodReport(store,records,'week',periodStart('week',+now),+now);
  expect(report).toMatchObject({workTakenIn:50000,paid:53000,received:1000});
  const profit=monthlyPieceProfit(store,records,+now);
  expect(profit.value).toBe(50000);
  expect(profit.byService?.[0].value).toBe(50000);
  render(<PeriodCompare store={store}/>);
  fireEvent.click(screen.getByText('Order value'));
  expect(screen.getByText('Delivery fees').nextElementSibling?.textContent).toBe('₦2,000');
  expect(screen.getByText('Total charged').nextElementSibling?.textContent).toBe('₦53,000');
});

it('estimates resolved repeat work without billing twice or guessing unknown costs',async()=>{
  const offline=vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
  try {
    const store=shop();
    records.push({...order('a','Ada','2026-12-04'),pieceCount:100,total:100000});
    const issue={id:'i',clientRef:'a',orderCode:'A104',customerName:'Ada',type:'Cleaning quality',noticedAt:'During work',
      note:'Test',by:'Test',createdAt:'2026-11-30',resolvedAt:'2026-12-09',rewashed:6,reironed:4} as LaundryIssue;
    const from=periodStart('month',+now);
    expect(repeatWorkCost(store,[issue],from,+now)).toMatchObject({soap:null,power:null,labour:null,complete:false});
    store.expenses=[{category:'Consumables',amount:3000,note:'Soap',date:'2026-12-01'},
      {category:'Consumables',amount:3000,note:'Soap',date:'2026-12-09'},
      {category:'Utilities',amount:6000,note:'Light',date:'2026-12-03'},
      {category:'Utilities',amount:9999,note:'Water',date:'2026-12-03'}] as any;
    store.pieceWork=[{approved:true,task:'ironing',at:'2026-12-05',amount:1000,quantity:10},
      {approved:false,task:'ironing',at:'2026-12-05',amount:9000,quantity:1}] as any;
    const before=JSON.stringify(store);
    expect(repeatWorkCost(store,[issue,{...issue,resolvedAt:'2026-11-30'}],from,+now))
      .toMatchObject({soap:180,power:300,labour:400,known:880,complete:true});
    await queueLaundryIssue(store.accessCode,'create',issue);
    render(<PeriodCompare store={store}/>);
    fireEvent.click(screen.getByRole('button',{name:'Month'}));
    fireEvent.click(screen.getByText('Repeat work'));
    expect(screen.getByText('₦880')).toBeTruthy();
    expect(screen.getAllByText(/6 rewashed · 4 re-ironed/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText('See affected orders'));
    expect(screen.getByText(/A104 · 6 rewashed/)).toBeTruthy();
    expect(JSON.stringify(store)).toBe(before);
  } finally {offline.mockRestore();}
});

it('carries a partial balance into the next week and counts the final handover once',()=>{
  const boundary=periodStart('week',+now);
  const first={id:'first',at:new Date(boundary-1).toISOString(),lines:[{garment:'Duvet',quantity:1}]};
  const last={...first,id:'last',at:new Date(boundary).toISOString()};
  const duvet={...order('duvet','Ada','2026-12-01'),pieceCount:2,workflowStage:'collected',
    stageUpdatedAt:last.at,pickups:[first,first,last,last]};
  expect(reconcileClothes([duvet],boundary-7*86400000,boundary)).toMatchObject({received:2,handed:1,expected:1});
  expect(reconcileClothes([duvet],boundary,+now)).toMatchObject({opening:1,handed:1,expected:0,uncertain:[]});
  expect(reconcileClothes([{...duvet,pickups:[first]}],boundary,+now)).toMatchObject({opening:1,handed:1,expected:0});
});

it('keeps an unclassified fee separate and withholds profit if the fee exceeds the order price',()=>{
  expect(sumCharges([{total:2500,deliveryFee:500}])).toMatchObject({laundry:2000,other:500,total:2500});
  records.push({...order('bad','Ada','2026-12-08'),deliveryFee:1500});
  expect(monthlyPieceProfit(shop(),records,+now).reason).toContain('Check pickup or delivery fees');
});

it.each([['walk_in',undefined],['delivery',0],['delivery',500],['pickup',500]] as const)(
  'shows only charged fees for %s with fee %s', (fulfillment,deliveryFee)=>{
    records.push({...order('fee','Ada','2026-12-08'),fulfillment,deliveryFee});
    render(<PeriodCompare store={shop()}/>);
    fireEvent.click(screen.getByText('Order value'));
    expect(!!screen.queryByText('Delivery fees')).toBe(fulfillment==='delivery' && !!deliveryFee);
    expect(!!screen.queryByText('Pickup fees')).toBe(fulfillment==='pickup' && !!deliveryFee);
    expect(!!screen.queryByText('Total charged')).toBe(!!deliveryFee);
    expect(screen.getByText('Laundry work').nextElementSibling?.textContent).toBe(deliveryFee ? '₦500' : '₦1,000');
  });

it('ranks laundry work without fees, keeping the full invoice balance separate',()=>{
  const store=shop();
  records.push({...order('a','Ada','2026-12-08'),total:3000,deliveryFee:2500},order('b','Ben','2026-12-09'));
  store.pendingPayments=[{id:'laundry-a',balance:2000,paid:1000} as any];
  expect(topCustomers(store,records,30,5,+now).list).toMatchObject([
    {name:'Ben',value:1000,owed:0},{name:'Ada',value:500,paid:1000,owed:2000}]);
});

it('excludes uncollected pickups and cloud edits from processing times',()=>{
  const due='2026-12-09T10:00:00';
  const edited={...order('edit','Ada','2026-12-08'),promisedFor:due,stageTimeFromOrderEdit:true,
    workflowStage:'collected',stageUpdatedAt:'2026-12-10T09:00:00'};
  records.push(edited,{...edited,workflowStage:'ready',clientRef:'ready'},
    {...order('wait','Ben','2026-12-08'),runStatus:'awaiting_pickup',promisedFor:due},
    {...order('here','Sam','2026-12-08'),fulfillment:'pickup',runStatus:'picked_up',
      runEvents:[{status:'picked_up',at:'2026-12-10T11:00:00'}]});
  expect(workInProgress(records,+now)).toMatchObject({total:1,groups:[{rows:[{minutes:60}]}]});
  expect(serviceSpeed(records,30,+now)).toMatchObject({now:{finished:0},lateNow:[]});
  expect(collectionTime(edited)).toBeNaN();
  expect(collectionTime({...edited,stageHistory:[{stage:'collected',at:due}]})).toBe(Date.parse(due));
});
