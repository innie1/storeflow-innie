import ToggleRow from '@/components/Toggle';
import { card, SubPage } from '../ui';
import type { SettingsState } from '../useSettings';
import { PHONE_ALERTS } from '@/lib/phone-alerts';

export default function NotificationsView({ s }: { s: SettingsState }) {
  const { keepsStock, setView, mgr, updateMgr } = s;
  return (
    <SubPage title="Notifications" onBack={() => setView('home')}>
      <div className={`${card} px-4 divide-y divide-border`}>
        <ToggleRow label="Insights" checked={mgr.notifyInsights} onChange={v => updateMgr({ notifyInsights: v })} />
        <ToggleRow label="Recommendations" checked={mgr.notifyRecommendations} onChange={v => updateMgr({ notifyRecommendations: v })} />
        <ToggleRow label="Alerts" checked={mgr.notifyAlerts} onChange={v => updateMgr({ notifyAlerts: v })} />
        <ToggleRow label="Weekly Recaps" checked={mgr.notifyWeeklyRecap} onChange={v => updateMgr({ notifyWeeklyRecap: v })} />
        <ToggleRow label="Monthly Reports" checked={mgr.notifyMonthlyReports} onChange={v => updateMgr({ notifyMonthlyReports: v })} />
        <ToggleRow label="Savings Reminders" checked={mgr.notifySavingsReminders} onChange={v => updateMgr({ notifySavingsReminders: v })} />
        {/* Customer requests are for stock a shop could carry; a service shop records none. */}
        {keepsStock && <ToggleRow label="Customer Request Alerts" checked={mgr.notifyCustomerRequests} onChange={v => updateMgr({ notifyCustomerRequests: v })} />}
        {keepsStock && <ToggleRow label="Low Stock Alerts" checked={mgr.notifyLowStock} onChange={v => updateMgr({ notifyLowStock: v })} />}
      </div>
      <p className="mt-5 mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Phone alerts</p>
      <div className={`${card} px-4 divide-y divide-border`}>
        {PHONE_ALERTS.map(alert => (
          <ToggleRow key={alert.key} label={alert.label} description={alert.description}
            checked={mgr.phoneAlerts?.[alert.key] === true}
            onChange={v => updateMgr({ phoneAlerts: { ...mgr.phoneAlerts, [alert.key]: v } })} />
        ))}
      </div>
      <p className="mt-2 px-1 text-[11px] leading-snug text-muted-foreground">These reach your phone even with StoreFlow closed, once notifications are on for this phone. New order alerts always come.</p>
    </SubPage>
  );
}
