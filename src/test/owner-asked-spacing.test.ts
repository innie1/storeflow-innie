import { describe, expect, it } from 'vitest';
import { readSource } from './helpers/source';

describe('the space the owner asked to win back', () => {
  it('home: no "Staff records last checked" line on the owner\'s phone', () => {
    const source = readSource('src/components/StoreIntegrityPanel.tsx');
    expect(source).not.toContain('Staff records last checked');
    // A worker's phone still says what is waiting to be sent.
    expect(source).toContain('waiting to sync');
  });

  it('Orders: Back sits close to what is under it', () => {
    expect(readSource('src/pages/Index.tsx')).toContain('className="-mb-2 -ml-1 flex w-fit items-center');
  });

  it('Analysis: no title or back arrow, the period buttons stay at the top, and Home leads out', () => {
    const analytics = readSource('src/components/analytics/BusinessAnalytics.tsx');
    expect(analytics).not.toContain('>Analysis</h1>');
    expect(analytics).not.toContain('ArrowLeft');
    expect(analytics).toMatch(/className="sticky z-20[^"]*"\s*style=\{\{ top: pinTop \}\} data-period-bar/);
    for (const nav of ['src/pages/index/BottomNav.tsx', 'src/pages/index/DesktopSidebar.tsx']) {
      expect(readSource(nav)).toContain("if (t.id === 'dashboard' && tab === 'dashboard') window.dispatchEvent(new CustomEvent('storeflow:home-tapped'));");
    }
    expect(readSource('src/components/dashboards/BusinessOwnerDashboard.tsx')).toContain("window.addEventListener('storeflow:home-tapped', close);");
  });

  it('Clothes and money: three small boxes in place of the sentences', () => {
    const card = readSource('src/components/laundry/LaundryFlowCard.tsx');
    expect(card).toContain('<FlowBox label="Brought in"');
    expect(card).toContain('<FlowBox label={`Paid · ${flow.paidShare}%`}');
    expect(card).toContain('<FlowBox label="Not paid"');
  });
});
