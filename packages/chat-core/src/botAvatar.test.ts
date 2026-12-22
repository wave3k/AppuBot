import { describe, expect, it } from 'vitest';
import { BotAccessory, BotShape } from '@appubot/protocol';
import { BOT_BODY, BOT_PARTS, botAvatarLook, botAvatarSvg, botFilterDefs, botFinish, botPointerInk, mixHex, orbTones } from './botAvatar';
import { characterBox } from './characters';
import { botMood, motionSeed } from './botMotion';

describe('bot avatar', () => {
  it('has a plain path body for every shape', () => {
    for (const s of BotShape.options) expect(BOT_BODY[s]).toMatch(/^M[\d\s.LQCAHVZ-]+Z$/);
  });

  it('keeps the visor and its eyes inside the 100 box, eyes inside the visor', () => {
    for (const s of BotShape.options) {
      const { visor: v, eyes } = botAvatarLook(s, '#2E8EFF');
      expect(v.x).toBeGreaterThan(0);
      expect(v.x + v.w).toBeLessThan(100);
      for (const e of eyes) {
        expect(e.x).toBeGreaterThan(v.x);
        expect(e.x + e.w).toBeLessThan(v.x + v.w);
        expect(e.y).toBeGreaterThan(v.y);
        expect(e.y + e.h).toBeLessThan(v.y + v.h);
      }
    }
  });

  it('paints the body in tones of its colour, with white eyes', () => {
    const look = botAvatarLook('circle', '#2E8EFF');
    expect(look.fill[1]).toBe('#2E8EFF');
    expect(look.fill[0]).toBe(mixHex('#2E8EFF', '#ffffff', 0.34));
    expect(look.fill[2]).not.toBe(look.fill[1]);
    expect(look.eye).toBe('#ffffff');
    expect(mixHex('#ff0000', '#0000ff', 0.5)).toBe('#800080');
    // a colour that won't read: the grey bot
    expect(botAvatarLook('circle', 'nope').fill[1]).toBe('#8e8e93');
  });

  it('rings the eyes on a light body, and edges a very light one', () => {
    expect(botAvatarLook('circle', '#2E8EFF').ring).toBeUndefined();
    expect(botAvatarLook('circle', '#9A68FF').ring).toBeUndefined();
    const yellow = botAvatarLook('circle', '#FFA826');
    const cream = botAvatarLook('circle', '#F4DFC8');
    expect(yellow.ring).toBeDefined();
    expect(cream.ring!.opacity).toBeGreaterThan(yellow.ring!.opacity);
    expect(yellow.outline).toBeUndefined();
    expect(cream.outline).toBeDefined();
    expect(botAvatarLook('circle', '#FFFFFF').outline).toBeDefined();
    expect(botAvatarSvg('circle', '#F4DFC8')).toContain('paint-order="stroke"');
    expect(botAvatarSvg('circle', '#2E8EFF')).not.toContain('paint-order');
  });

  it('draws plain when small, soft from 32 px, and fuzz from 64 px where a place asks for it', () => {
    expect([16, 31, 32, 63, 64, 140].map((px) => botFinish(px))).toEqual(['plain', 'plain', 'soft', 'soft', 'fuzz', 'fuzz']);
    expect(botFinish(124, false)).toBe('soft');
    expect(botAvatarSvg('circle', '#2E8EFF', 640)).toContain('<feTurbulence');
    expect(botAvatarSvg('circle', '#2E8EFF', 60)).toContain('<feGaussianBlur');
    expect(botAvatarSvg('circle', '#2E8EFF', 60)).not.toContain('<feTurbulence');
    expect(botAvatarSvg('circle', '#2E8EFF', 24)).not.toContain('<filter');
    expect(botFilterDefs()).toContain('id="ab-bot-fuzz"');
  });

  it("edges a very light bot's pointer dark so it shows on white windows", () => {
    expect(botPointerInk('#2E8EFF')).toEqual({ edge: '#ffffff', ripple: '#2E8EFF' });
    const light = botPointerInk('#F4F1E8');
    expect(light.edge).toBe('#5d5c58');
    expect(light.ripple).toBe('#7a7974');
  });

  it('takes its mood from the presence badge and seeds each avatar apart', () => {
    expect(botMood(null)).toBe('rest');
    expect(botMood('working')).toBe('working');
    expect(botMood('needs-you')).toBe('needs-you');
    const seeds = [':r1:', ':r2:', ':r3:', ':r4:'].map(motionSeed);
    for (const x of seeds) expect(x >= 0 && x < 1).toBe(true);
    expect(new Set(seeds).size).toBe(seeds.length);
    expect(motionSeed(':r1:')).toBe(seeds[0]);
  });
});

describe('orbTones', () => {
  it('draws every bot’s orb as a light tone over a deep one, in its own hue', () => {
    // a blue bot gets the plain blue sky
    expect(orbTones('#2E8EFF')).toEqual(['#b8e2ff', '#1c7ef2']);
    const [light, deep] = orbTones('#FF7A1F');
    expect(light).toBe('#ffcbb8');
    expect(deep).toBe('#f2731c');
    // a grey bot stays grey
    expect(orbTones('#8E8E93')).toEqual(['#dadadd', '#82828d']);
  });
});

describe('bodies with moving parts', () => {
  it('draws each as its hull and parts, each a plain closed path, turning round a pivot inside the box', () => {
    for (const s of ['cat', 'robot', 'star', 'flower', 'bunny', 'sprout', 'crown'] as const) {
      const p = BOT_PARTS[s]!;
      expect(p.hull === '' || /^M[\d\s.LQCAHVZ-]+Z$/.test(p.hull), s).toBe(true);
      expect(p.parts.length, s).toBeGreaterThan(0);
      for (const part of p.parts) {
        expect(part.d, s).toMatch(/^M[\d\s.LQCAHVZ-]+Z$/);
        expect(part.x).toBeGreaterThan(0);
        expect(part.x).toBeLessThan(100);
        expect(part.y).toBeGreaterThan(0);
        expect(part.y).toBeLessThan(100);
      }
      expect(botAvatarLook(s, '#2E8EFF').parts, s).toBe(p);
    }
  });

  it('keeps the whole shape in BOT_BODY for still drawings, and gives a character no parts', () => {
    expect(botAvatarLook('circle', '#2E8EFF').parts).toBeUndefined();
    expect(botAvatarLook('cat', '#2E8EFF').body).toBe(BOT_BODY.cat);
    expect(botAvatarSvg('robot', '#2E8EFF')).toContain(BOT_BODY.robot);
  });
});

describe('what a bot wears', () => {
  const inBox = (d: string, what: string) => {
    const box = characterBox(d)!;
    expect(box, what).not.toBeNull();
    expect(box.x0, what).toBeGreaterThan(-3);
    expect(box.x1, what).toBeLessThan(103);
    expect(box.y0, what).toBeGreaterThan(-3);
    expect(box.y1, what).toBeLessThan(103);
  };

  it('draws every accessory on every shape inside the box, the body making room', () => {
    for (const s of BotShape.options) {
      const bare = botAvatarLook(s, '#2E8EFF');
      expect(bare.wear).toBeUndefined();
      for (const a of BotAccessory.options) {
        const look = botAvatarLook(s, '#2E8EFF', a);
        expect(look.wear?.kind, s + ' ' + a).toBe(a);
        const layers = [...look.wear!.back, ...look.wear!.front];
        expect(layers.length, s + ' ' + a).toBeGreaterThan(0);
        for (const l of layers) {
          expect(l.d, s + ' ' + a).toMatch(/^M[\d\s.LQCMZ-]+$/);
          inBox(l.d, s + ' ' + a);
        }
        const box = characterBox(look.body)!;
        expect(box.y0, s + ' ' + a).toBeGreaterThanOrEqual(bare.box.y0 - 0.5);
        expect(box.y1, s + ' ' + a).toBeLessThan(100);
        if (a !== 'glasses') expect(box.y1 - box.y0, s + ' ' + a).toBeLessThan(bare.box.y1 - bare.box.y0);
      }
    }
  });

  it('keeps the eyes in their lenses behind glasses, and the moving parts with the body', () => {
    const bare = botAvatarLook('circle', '#2E8EFF');
    const look = botAvatarLook('circle', '#2E8EFF', 'glasses');
    expect(look.body).toBe(bare.body);
    expect(look.eyes[0].w).toBeLessThan(bare.eyes[0].w);
    expect(look.eyes[1].x - look.eyes[0].x).toBeGreaterThan(bare.eyes[1].x - bare.eyes[0].x);
    expect(look.reach!.yaw).toBeLessThan(10);
    expect(look.wear!.overEyes).toBe(true);
    const cat = botAvatarLook('cat', '#2E8EFF', 'cap');
    expect(cat.parts!.parts.map((p) => p.name)).toEqual(['ear-l', 'ear-r']);
    expect(cat.parts!.hull).not.toBe(BOT_PARTS.cat!.hull);
    expect(cat.middle).toBe(50);
    // the cap sits on the head, as wide as it, not between the ears
    const cap = characterBox(cat.wear!.front[1]!.d)!;
    expect(cap.x1 - cap.x0).toBeGreaterThan(30);
  });

  it('wears nothing it does not know, and draws what it wears in the still picture', () => {
    expect(botAvatarLook('circle', '#2E8EFF', 'crown' as never).wear).toBeUndefined();
    expect(botAvatarLook('circle', '#2E8EFF', null).wear).toBeUndefined();
    expect(botAvatarSvg('circle', '#2E8EFF', 640, { accessory: 'cap' })).toContain('class="ab-bot-wear"');
    expect(botAvatarSvg('circle', '#2E8EFF', 640)).not.toContain('ab-bot-wear');
  });
});
