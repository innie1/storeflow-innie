import { StoreData } from '@/types/store';
import { runsATill } from '@/lib/business-runtime';
import { canSeeMoney } from '@/lib/permissions';
import AttendantDashboard from '@/components/dashboards/AttendantDashboard';
import OwnerDashboard from '@/components/dashboards/OwnerDashboard';
import ManagerDashboard from '@/components/dashboards/ManagerDashboard';
import CashierDashboard from '@/components/dashboards/CashierDashboard';
import InventoryDashboard from '@/components/dashboards/InventoryDashboard';
import AccountantDashboard from '@/components/dashboards/AccountantDashboard';
import SupervisorDashboard from '@/components/dashboards/SupervisorDashboard';
import BusinessOwnerDashboard from '@/components/dashboards/BusinessOwnerDashboard';
import LaundryStaffHome from '@/components/dashboards/LaundryStaffHome';
import { resolveBusinessType } from '@/lib/business-runtime';

interface DashboardProps {
  store: StoreData;
  orders?: any[];
  onNavigate: (tab: any, lowStock?: boolean) => void;
  currentUser?: any;
}

export default function Dashboard({ store, orders = [], onNavigate, currentUser }: DashboardProps) {
  const role = currentUser?.role;
  const isBusinessTemplateStore = [
    'laundry',
    'gas_filling',
    'restaurant',
    'food',
    'clothing',
    'electronics',
    'games',
    'other',
  ].includes(store.storeType || '');

  // Owners of configured business types get the lightweight business workspace.
  // Gaming is included here deliberately: the generic OwnerDashboard assumes a
  // normal product/inventory store and can fail on a freshly-created games store.
  // Staff roles keep their existing permission-focused dashboards.
  if ((role === 'owner' || !role) && isBusinessTemplateStore) {
    return <BusinessOwnerDashboard store={store} orders={orders} onNavigate={onNavigate} currentUser={currentUser} />;
  }

  // Every worker in a laundry gets the day's work, each seeing only what their
  // role can open. The owner keeps their own dashboard above.
  if (role && role !== 'owner' && resolveBusinessType(store) === 'laundry') {
    return <LaundryStaffHome store={store} orders={orders} onNavigate={onNavigate} currentUser={currentUser} />;
  }

  switch (role) {
    case 'manager':
      return <ManagerDashboard store={store} onNavigate={onNavigate} />;
    case 'cashier':
      return <CashierDashboard store={store} onNavigate={onNavigate} />;
    case 'inventory':
      return <InventoryDashboard store={store} onNavigate={onNavigate} />;
    case 'accountant':
      return <AccountantDashboard store={store} onNavigate={onNavigate} />;
    // SupervisorDashboard is entirely shift floats and drawer tallies. A shop
    // with no till has none of those, so it rendered an empty screen to
    // somebody whose job is watching the floor; they get the work view there.
    // Floats and tallies are money too, so a supervisor who has not been
    // trusted with it gets the work view in any shop.
    case 'supervisor':
      return runsATill(store) && canSeeMoney(currentUser)
        ? <SupervisorDashboard store={store} onNavigate={onNavigate} />
        : <AttendantDashboard store={store} onNavigate={onNavigate} userName={currentUser?.name} />;
    // Without this branch an attendant fell through to `default` and was
    // handed the owner's dashboard: store health, lifetime revenue and
    // "Log Expense", none of which is their job or their business.
    case 'attendant':
      return <AttendantDashboard store={store} onNavigate={onNavigate} userName={currentUser?.name} />;
    case 'custom':
      if (currentUser?.permissions?.reports) {
        return <OwnerDashboard store={store} orders={orders} onNavigate={onNavigate} />;
      }
      if (currentUser?.permissions?.sales) {
        return <CashierDashboard store={store} onNavigate={onNavigate} />;
      }
      if (currentUser?.permissions?.inventory) {
        return <InventoryDashboard store={store} onNavigate={onNavigate} />;
      }
      return <CashierDashboard store={store} onNavigate={onNavigate} />;
    case 'owner':
    default:
      return <OwnerDashboard store={store} orders={orders} onNavigate={onNavigate} />;
  }
}
