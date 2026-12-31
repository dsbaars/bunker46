import { mount } from '@vue/test-utils';
import type { PermissionDescriptor } from '@bunker46/shared-types';
import { describe, expect, it } from 'vitest';
import PermissionPicker from './PermissionPicker.vue';

function mountPicker(modelValue: PermissionDescriptor[]) {
  const wrapper = mount(PermissionPicker, {
    props: {
      modelValue,
      'onUpdate:modelValue': (value: PermissionDescriptor[]) =>
        wrapper.setProps({ modelValue: value }),
    },
  });
  return wrapper;
}

describe('PermissionPicker', () => {
  it('shows every permission and removes one', async () => {
    const wrapper = mountPicker([{ method: 'sign_event' }, { method: 'nip44_decrypt' }]);
    const picked = wrapper.findAll('[data-testid="picked-permission"]');
    expect(picked.map((p) => p.text().replace(/\s*×$/, ''))).toEqual([
      'sign_event (all kinds)',
      'nip44_decrypt',
    ]);
    await picked[1]!.get('button').trigger('click');
    expect(wrapper.props('modelValue')).toEqual([{ method: 'sign_event' }]);
  });

  it('can be emptied, and says what that means', async () => {
    const wrapper = mountPicker([{ method: 'sign_event', kind: 1 }]);
    await wrapper.get('[title="Remove"]').trigger('click');
    expect(wrapper.props('modelValue')).toEqual([]);
    expect(wrapper.text()).toContain('able to do nothing');
  });

  it('grants everything and clears it again', async () => {
    const wrapper = mountPicker([{ method: 'sign_event', kind: 1 }]);
    await wrapper.get('[title="Grant all (all kinds)"]').trigger('click');
    expect(wrapper.props('modelValue')).toHaveLength(5);
    await wrapper.get('[title="Clear all"]').trigger('click');
    expect(wrapper.props('modelValue')).toEqual([]);
  });

  it('adds a kind once', async () => {
    const wrapper = mountPicker([]);
    for (let i = 0; i < 2; i++) {
      await wrapper.get('input').setValue('30078');
      await wrapper.get('input').trigger('keyup.enter');
    }
    expect(wrapper.props('modelValue')).toEqual([{ method: 'sign_event', kind: 30078 }]);
  });
});
