import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PredictionsTab from '@/components/manager/PredictionsTab';
import type { ManagerState } from '@/components/manager/useManager';
import type { StoreData } from '@/types/store';
vi.mock('@/components/manager/RepaymentPredictionsCard',()=>({default:()=>null}));
afterEach(()=>{cleanup();vi.useRealTimers();});
function show(empty = false) {
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-10T10:00:00+01:00'));
  const sales = empty ? [] : Array.from({length:60},(_,i)=>({id:`s${i}`,date:new Date(Date.UTC(2026,11,9-i,12)).toISOString(),total:10000,profit:10000}));
  const store = {id:'test',storeType:'laundry',createdAt:'2026-01-01',sales,expenses:sales.slice(0,30).map(s=>({id:s.id,date:s.date,amount:12000,category:'Utilities'}))} as StoreData;
  render(<PredictionsTab s={{store,settings:{revenueForecasts:true,profitForecasts:true},horizons:[7],forecastHorizonDays:7,FORECAST_LABELS:{7:'7 Days'},setForecastHorizonDays:vi.fn(),setPredictionHistoryOpen:vi.fn()} as unknown as ManagerState}/>);
}
it('shows the shortfall and labels historical checks honestly',()=>{
  show();expect(screen.getByText('₦-14,000')).toBeInTheDocument();expect(screen.getByText('After costs')).toBeInTheDocument();
  expect(screen.queryByText(/How sure/)).not.toBeInTheDocument();
  // The week list and notes stay folded until Details is tapped.
  expect(screen.queryByText('How close past forecasts came')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:/Details/}));
  expect(screen.getByText('How close past forecasts came')).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'See forecasts saved each day'})).toBeInTheDocument();
});
it('does not present a zero-to-zero forecast as a useful prediction for an empty shop',()=>{
  show(true);expect(screen.queryByText('Money in')).not.toBeInTheDocument();expect(screen.getByText('Too new to score')).toBeInTheDocument();expect(screen.getByText('Sell for a few days and a forecast will show here.')).toBeInTheDocument();
});
