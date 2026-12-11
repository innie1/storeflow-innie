// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { publicStorefrontRowToStoreData } from '@/lib/public-storefront';
import { publicStoreRef } from '@/lib/qr-code';
import { readSource } from './helpers/source';

/*
 * The shop access code is the owner's key. It used to be handed out by the
 * public storefront and written into QR codes and receipts; anybody holding it
 * could change the laundry's orders. It must stay off everything a customer
 * can see.
 */
describe('the shop access code stays off public things', () => {
  it('names a shop in public by its Store ID or cloud id, never the code', () => {
    expect(publicStoreRef({ storeId: 'SF-ABC123', id: 'uuid-1', accessCode: 'SECRET' } as any)).toBe('SF-ABC123');
    expect(publicStoreRef({ id: 'uuid-1', accessCode: 'SECRET' } as any)).toBe('uuid-1');
    expect(publicStoreRef({ accessCode: 'SECRET' } as any)).toBe('');
  });

  it('opens a storefront from the public answer, which no longer has the code', () => {
    const store = publicStorefrontRowToStoreData({
      id: 'uuid-1', store_id: 'SF-ABC123', business_name: 'Clean Shop',
      data: { storeName: 'Clean Shop', products: [], accessCode: 'SECRET' },
    });
    expect(store?.storeId).toBe('SF-ABC123');
    expect(store?.id).toBe('uuid-1');
    expect(JSON.stringify(store)).not.toContain('SECRET');
  });

  it('keeps it out of QR codes, receipts and store links', () => {
    for (const file of [
      'src/components/qr/QRHub.tsx',
      'src/components/SaleReceipt.tsx',
      'src/components/settings/useSettings.tsx',
      'src/components/settings/views/BarcodeView.tsx',
      'src/components/settings/ProductQRRow.tsx',
      'src/components/store-access/AccessQrScanner.tsx',
      'src/lib/store-cloud-sync.ts',
    ]) {
      const source = readSource(file);
      expect(source, file).not.toMatch(/storeId:\s*store\.accessCode/);
      expect(source, file).not.toMatch(/storeId\s*\|\|\s*[\w.]*accessCode(?!\s*===)/);
      expect(source, file).not.toMatch(/generateStoreUrl\([^)]*accessCode/);
    }
  });

  it('sends counter work through the doors that check the owner', () => {
    const source = readSource('src/lib/laundry-offline.ts');
    for (const door of ['create_laundry_walkin_v2', 'update_laundry_walkin_stage', 'change_laundry_customer', 'change_laundry_service']) {
      expect(source).not.toContain(`'${door}'`);
    }
    for (const door of ['laundry_walkin_from_counter', 'laundry_stage_from_counter', 'laundry_customer_from_counter', 'laundry_service_from_counter']) {
      expect(source).toContain(`'${door}'`);
    }
  });
});
