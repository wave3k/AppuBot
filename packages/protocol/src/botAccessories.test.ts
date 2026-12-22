import { describe, expect, it } from 'vitest';
import { BotAccessory, BotSchema, botAccessoriesOf } from './entities';
import { Methods } from './wire';

const bot = (over: Record<string, unknown> = {}) => BotSchema.parse({ id: 'bot_a', slug: 'a', name: 'A', shape: 'circle', workspace: '/tmp/a', createdAt: 1, updatedAt: 1, providerId: 'claude-code', ...over });

describe('what a bot wears', () => {
  it('is nothing unless it says, and nothing for one this build doesn’t know', () => {
    expect(bot().accessory).toBeUndefined();
    expect(bot({ accessory: 'cap' }).accessory).toBe('cap');
    expect(bot({ accessory: 'monocle' }).accessory).toBeUndefined();
    expect(bot({ accessory: 7 }).accessory).toBeUndefined();
  });
  it('comes off with an empty one in an update', () => {
    const update = Methods['bots.update'].params;
    expect(update.parse({ id: 'bot_a', patch: { accessory: '' } }).patch.accessory).toBe('');
    expect(update.parse({ id: 'bot_a', patch: { accessory: 'bow' } }).patch.accessory).toBe('bow');
  });
  it('is offered only where the computer lists it', () => {
    expect(botAccessoriesOf(null)).toEqual([]);
    expect(botAccessoriesOf({})).toEqual([]);
    expect(botAccessoriesOf({ botAccessories: [...BotAccessory.options] })).toEqual(BotAccessory.options);
    expect(botAccessoriesOf({ botAccessories: ['glasses', 'cap', 'monocle'] })).toEqual(['cap', 'glasses']);
  });
});
