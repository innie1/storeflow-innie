import { afterEach, describe, expect, it, vi } from 'vitest';
import { forecastHorizon, forecastTrackRecord } from '@/lib/manager-intel/forecast';
import { forecastDay, forecastDate, FORECAST_DAY as DAY } from '@/lib/forecast-calendar';
import { reconcilePredictions, logPrediction, type PredictionLogRow } from '@/lib/prediction-log';
import { askFlowMarketplace } from '@/lib/flow-marketplace-intel';
import type { StoreData } from '@/types/store';
const { insert } = vi.hoisted(() => ({ insert: vi.fn().mockResolvedValue({ error: null }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ insert }) } }));
const NOW = new Date('2026-12-10T09:00:00+01:00');
const today = forecastDay(NOW);
function shop(days = 60, daily = 10_000): StoreData {
  return { id:'forecast-test-shop',storeId:'TEST',storeName:'Forecast test laundry',accessCode:'LOCAL-TEST',storeType:'laundry',
    createdAt:new Date(today - 120 * DAY).toISOString(),products:[],expenses:[],
    sales:Array.from({length:days},(_,i)=>({id:`s${i}`,date:new Date(today-(i+1)*DAY+12*3600000).toISOString(),total:daily,profit:daily,quantity:1,unitPrice:daily,productId:'laundry',productName:'Laundry'})),
  } as StoreData;
}
afterEach(()=>{vi.useRealTimers();vi.clearAllMocks();});
describe('forecast test shop',()=>{
  it('ignores an unfinished day and predicts a steady 70,000 week',()=>{
    const s=shop();const before=forecastHorizon(s,7,NOW);
    s.sales.push({...s.sales[0],id:'today',date:NOW.toISOString(),total:2000});
    expect(forecastHorizon(s,7,NOW)).toEqual(before);expect(before.expectedRevenue).toBe(70000);
  });
  it('learns closed Sundays',()=>{
    const s=shop();s.sales=s.sales.filter(x=>new Date(forecastDay(x.date)+3600000).getUTCDay()!==0);
    expect(forecastHorizon(s,1,new Date('2026-12-12T09:00:00+01:00')).expectedRevenue).toBe(0);
    expect(forecastHorizon(s,7,NOW).expectedRevenue).toBe(60000);
  });
  it('includes a newest-day outlier in uncertainty without inventing growth',()=>{
    const s=shop();const before=forecastHorizon(s,7,NOW);s.sales[0].total=100000;
    const after=forecastHorizon(s,7,NOW);expect(after.expectedRevenue).toBe(70000);
    expect(after.revenueHigh).toBeGreaterThan(before.revenueHigh);
    expect(after.historicalAccuracyPct).toBeLessThan(before.historicalAccuracyPct!);
  });
  it('does not improve confidence with receipts outside the window',()=>{
    const s=shop(4);const before=forecastHorizon(s,7,NOW);
    s.sales.push(...shop(90).sales.filter(x=>forecastDay(x.date)<today-30*DAY));
    expect(forecastHorizon(s,7,NOW)).toEqual(before);
  });
  it('marks empty history unavailable',()=>{
    expect(forecastHorizon(shop(0),7,NOW)).toMatchObject({hasHistory:false,daysObserved:0,historicalAccuracyPct:null,confidencePct:0});
  });
  it('cannot claim measured accuracy for a year from 30 days',()=>{
    const f=forecastHorizon(shop(),365,NOW);expect(f.historicalAccuracyPct).toBeNull();expect(f.expectedRevenue).toBe(3650000);
  });
  it('preserves shortfalls and agrees with Flow',()=>{
    vi.useFakeTimers();vi.setSystemTime(NOW);const s=shop();
    s.expenses=s.sales.slice(0,30).map(x=>({id:x.id,date:x.date,amount:12000,category:'Utilities'}));
    const f=forecastHorizon(s,7,NOW);expect(f.expectedExpenses).toBe(84000);expect(f.expectedNetProfit).toBe(-14000);
    expect(askFlowMarketplace(s,'what should I expect next month?')?.text).toContain('₦-60,000 after running costs');
  });
  it('includes scheduled annual rent without double counting the historical payment',()=>{
    const s=shop();s.profile={rent:{isRented:true,amount:120000,frequency:'yearly',dueDate:'2026-12-15'}};
    expect(forecastHorizon(s,7,NOW).expectedExpenses).toBe(120000);
    s.expenses=[{id:'rent',amount:120000,category:'Rent',date:'2026-11-20'}];
    expect(forecastHorizon(s,7,NOW).expectedExpenses).toBe(120000);
  });
  it('replaces matching bill history but retains other costs and ignores restocking',()=>{
    const s=shop();s.recurringBills=[{id:'net',label:'Internet',category:'Utilities',active:true,amount:7000,frequency:'weekly',nextDueDate:'2026-12-11'}];
    s.expenses=[{id:'a',category:'Utilities',note:'Internet (recurring bill)',amount:7000,date:'2026-12-04'},
      {id:'b',category:'Utilities',note:'Water',amount:3000,date:'2026-12-04'},
      {id:'c',category:'Other',source:'restock',amount:90000,date:'2026-12-04'}];
    expect(forecastHorizon(s,7,NOW).expectedExpenses).toBe(7700);
  });
  it('retains the 31st after February',()=>{
    const s=shop();s.recurringBills=[{id:'b',label:'Bill',category:'Other',active:true,amount:1000,frequency:'monthly',nextDueDate:'2026-01-31'}];
    expect(forecastHorizon(s,1,new Date('2026-03-30T12:00:00+01:00')).expectedExpenses).toBe(1000);
    expect(forecastHorizon(s,1,new Date('2026-03-27T12:00:00+01:00')).expectedExpenses).toBe(0);
  });
  it('preserves negative gross margins',()=>{
    const s=shop();s.sales.forEach(x=>{x.profit=-1000;});const f=forecastHorizon(s,7,NOW);
    expect(f.expectedProfit).toBe(-7000);expect(f.profitLow).toBeLessThan(f.expectedProfit);expect(f.profitHigh).toBeGreaterThan(f.expectedProfit);
  });
  const row:PredictionLogRow={id:'log',label:'Tomorrow',horizon_days:1,predicted_revenue:10000,predicted_profit:10000,log_date:'2026-12-10',target_date:'2026-12-11',feedback:null,created_at:NOW.toISOString()};
  it('checks the right day using shop midnight and waits for it to finish',()=>{
    const s=shop(0);s.sales=[{date:'2026-12-10T12:00:00+01:00',total:10000,profit:10000},
      {date:'2026-12-10T23:00:00Z',total:1500,profit:1500},
      {date:'2026-12-11T22:59:59Z',total:2500,profit:2500},
      {date:'2026-12-11T23:00:00Z',total:90000,profit:90000}] as StoreData['sales'];
    expect(reconcilePredictions(s,[row],new Date('2026-12-11T22:59:00Z'))[0].resolved).toBe(false);
    expect(reconcilePredictions(s,[row],new Date('2026-12-11T23:00:00Z'))[0]).toMatchObject({resolved:true,actualRevenue:4000,actualProfit:4000,accuracyPct:40});
  });
  it('logs the shop date explicitly when UTC is yesterday',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-10T23:30:00Z'));
    await logPrediction(shop(),forecastHorizon(shop(),1));
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({log_date:'2026-12-11',target_date:'2026-12-12'}));
    expect(forecastDate('2026-12-10T23:00:00Z')).toBe('2026-12-11');
  });
  it('does not save a forecast without history',async()=>{
    await logPrediction(shop(0),forecastHorizon(shop(0),7,NOW));expect(insert).not.toHaveBeenCalled();
  });
  it('does not leak future receipts into historical checks',()=>{
    const s=shop();const before=forecastTrackRecord(s,7,NOW);
    expect(before.checks).toHaveLength(4);expect(before.checks.every(c=>c.predicted===70000&&c.actual===70000)).toBe(true);
    s.sales.push({...s.sales[0],id:'future',date:'2027-01-01',total:999999});expect(forecastTrackRecord(s,7,NOW)).toEqual(before);
  });
});
