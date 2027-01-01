import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import AboutCard from './AboutCard.vue';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }));
vi.mock('@/lib/build-info', () => ({
  webBuildInfo: { version: '1.2.3', commit: 'a'.repeat(40) },
}));

const writeText = vi.fn();

async function mountCard() {
  const wrapper = mount(AboutCard);
  await flushPromises();
  return wrapper;
}

beforeEach(() => vi.stubGlobal('navigator', { clipboard: { writeText } }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('AboutCard', () => {
  it('shows one version when the server and the web interface are the same', async () => {
    vi.mocked(api.get).mockResolvedValue({ version: '1.2.3', commit: A });
    const wrapper = await mountCard();

    expect(api.get).toHaveBeenCalledWith('/version');
    expect(wrapper.findAll('dl')).toHaveLength(1);
    expect(wrapper.text()).toContain('1.2.3');
    expect(wrapper.get('a').text()).toBe('aaaaaaa');
    expect(wrapper.get('a').attributes('href')).toBe(
      `https://github.com/bunker46/bunker46/commit/${A}`,
    );
    expect(wrapper.find('[role=alert]').exists()).toBe(false);

    await wrapper.get('button').trigger('click');
    expect(writeText).toHaveBeenCalledWith(`Bunker46 1.2.3 (${A})`);
  });

  it('warns when the server runs another commit', async () => {
    vi.mocked(api.get).mockResolvedValue({ version: '1.2.3', commit: B });
    const wrapper = await mountCard();

    expect(wrapper.findAll('a').map((a) => a.text())).toEqual(['bbbbbbb', 'aaaaaaa']);
    expect(wrapper.find('[role=alert]').exists()).toBe(true);

    await wrapper.get('button').trigger('click');
    expect(writeText).toHaveBeenCalledWith(`Bunker46 server 1.2.3 (${B}), web 1.2.3 (${A})`);
  });

  it('shows an unknown commit without a warning', async () => {
    vi.mocked(api.get).mockResolvedValue({ version: '1.2.3', commit: null });
    const wrapper = await mountCard();

    expect(wrapper.findAll('dl')).toHaveLength(2);
    expect(wrapper.text()).toContain('unknown');
    expect(wrapper.find('[role=alert]').exists()).toBe(false);
  });

  it('still shows the web interface when the server does not answer', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('404'));
    const wrapper = await mountCard();

    expect(wrapper.text()).toContain('unknown');
    expect(wrapper.get('a').text()).toBe('aaaaaaa');
  });

  it('has no copy button without a clipboard (plain HTTP)', async () => {
    vi.stubGlobal('navigator', {});
    vi.mocked(api.get).mockResolvedValue({ version: '1.2.3', commit: A });
    expect((await mountCard()).find('button').exists()).toBe(false);
  });
});
