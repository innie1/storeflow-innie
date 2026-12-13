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
