// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { consumeAppBack } from '../../hooks/useBackHandler';
import { t } from '../../i18n';
import OnboardingFlow from '../OnboardingFlow';

afterEach(cleanup);

it('advances once per connection and lets both Back controls return to sign-in', () => {
  const props = {
    onChangeServerConfig: vi.fn(),
    onTestConnection: vi.fn(),
    onPairingLogin: vi.fn(),
    onChangeStorageDirectory: vi.fn(),
    storageDirectory: { label: 'Books', uri: 'downloads://Books' },
    onComplete: vi.fn(),
  };
  const flow = (connected: boolean) => (
    <OnboardingFlow {...props} serverConfig={{
      url: 'https://example.test',
      connectionStatus: connected ? 'connected' : 'disconnected',
    }} />
  );
  const view = render(flow(false));
  view.rerender(flow(true));
  fireEvent.click(view.getByText(t('common.back')));
  expect(view.getByText(t('onboardingFlow.connectedToTheServer'))).toBeTruthy();
  fireEvent.click(view.getByText(t('onboardingFlow.next')));
  act(() => { expect(consumeAppBack()).toBe(true); });
  expect(view.getByText(t('onboardingFlow.connectedToTheServer'))).toBeTruthy();
});
