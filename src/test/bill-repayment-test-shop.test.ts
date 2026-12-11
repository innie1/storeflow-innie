import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreData } from '@/types/store';
import { markRecurringBillPaid } from '@/lib/store-data/recurring-bills';
import { getRepaymentInsights } from '@/lib/manager-intel/repayments';
const disk = vi.hoisted(() => ({ shop: null as StoreData | null, writes: 0, fail: false }));
vi.mock('@/lib/store-data/load-save', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/store-data/load-save')>()),
  saveStore: (store: StoreData) => {
    disk.writes++;
    if (disk.fail) throw new Error('interrupted');
    disk.shop = structuredClone(store);
  },
  loadStore: () => disk.shop,
}));
const jan = '2027-01-31T12:00:00.000Z';
function shop(): StoreData {
  return { id:'test',accessCode:'BILLTEST',storeType:'laundry',sales:[],products:[],expenses:[],pendingPayments:[],
    cashBalance:20000,recurringBills:[{id:'net',label:'Internet',amount:5000,category:'Other',frequency:'monthly',active:true,nextDueDate:jan}]
  } as unknown as StoreData;
}
beforeEach(()=>{disk.shop=null;disk.writes=0;disk.fail=false;localStorage.clear();});
afterEach(()=>vi.useRealTimers());
describe('bill and repayment test shop',()=>{
  it('keeps the expense and due date together across an interruption and stale retry',()=>{
    const original=shop();
    disk.fail=true;
    expect(()=>markRecurringBillPaid(original,'net',jan)).toThrow('interrupted');
    expect(disk.shop).toBeNull();
    disk.fail=false;
    markRecurringBillPaid(original,'net',jan);
    const retry=markRecurringBillPaid(original,'net',jan);
    expect(retry.expenses).toHaveLength(1);
    expect(retry.expenses[0].amount).toBe(5000);
    expect(disk.writes).toBe(2); // one failed write, one successful write
    expect(retry.recurringBills![0].nextDueDate).toBe('2027-02-28T12:00:00.000Z');
  });
  it('resumes a partially saved old bill without a second expense',()=>{
    const original=shop();
    original.expenses=[{id:'old',category:'Other',amount:5000,date:jan,recurringBillId:'net',billDueDate:jan}];
    const result=markRecurringBillPaid(original,'net',jan);
    expect(result.expenses).toEqual(original.expenses);
    expect(result.recurringBills![0].nextDueDate).toMatch(/^2027-02-28/);
  });
  it.each([[2027,28],[2028,29]])('keeps the January 31 anchor through February in %i',(year,last)=>{
    const original=shop(), due=jan.replace('2027',String(year));
    original.recurringBills![0].nextDueDate=due;
    const feb=markRecurringBillPaid(original,'net',due);
    const next=feb.recurringBills![0].nextDueDate;
    expect(next).toBe(year+'-02-'+last+'T12:00:00.000Z');
    expect(markRecurringBillPaid(feb,'net',next).recurringBills![0].nextDueDate).toBe(year+'-03-31T12:00:00.000Z');
  });
  it('withholds stale dates until another payment or agreed date',()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2027-02-20T12:00:00Z'));
    const s=shop();
    s.pendingPayments=[{id:'debt',status:'pending',customerName:'Ada',total:9000,paid:2000,balance:7000,
      createdAt:'2027-02-01',events:[{date:'2027-02-04',amount:1000},{date:'2027-02-07',amount:1000}]}] as StoreData['pendingPayments'];
    const insight=()=>getRepaymentInsights(s).customers[0];
    expect(insight()).toMatchObject({paymentOverdue:true,predictedNextPaymentDate:undefined,predictedFullClearDate:undefined});
    s.pendingPayments![0].dueDate='2027-02-25';
    expect(insight().predictedNextPaymentDate).toMatch(/^2027-02-25/);
    delete s.pendingPayments![0].dueDate;
    s.pendingPayments![0].events.push({date:'2027-02-20',amount:1000});
    expect(insight().paymentOverdue).toBe(false);
    expect(Date.parse(insight().predictedFullClearDate!)).toBeGreaterThan(Date.now());
  });
});
