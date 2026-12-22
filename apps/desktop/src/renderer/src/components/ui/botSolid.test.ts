// @vitest-environment happy-dom
/**
 * The avatar's markup (botSolid.ts): the body in its finish, the face cut to it where chat-core's botFace puts it, what
 * it wears behind and in front, the smile for AppuBot itself, a picture drawn round with no face.
 */
import { describe, expect, it } from 'vitest';
import { BOT_FACE_REST, botAvatarLook, botBoxPath, botFace, botFaceGeo } from '@appubot/chat-core';
import { botSolidHtml, faceNodes } from './botSolid';

describe('the avatar markup', () => {
  it('wears one face on every figure: an eye on each side and its smile, cut to the body', () => {
    for (const shape of ['circle', 'drop', 'hex', 'triangle'] as const) {
      const look = botAvatarLook(shape, '#FF7A1F');
      const html = botSolidHtml({ look, middle: 50, id: 'c1' });
      expect(html.match(/class="ab-bot-eye"/g), shape).toHaveLength(2);
      expect(html.match(/class="ab-bot-smile"/g), shape).toHaveLength(2);
      expect(html).toContain('<clipPath id="c1">');
      expect(html).toContain('clip-path="url(#c1)"');
      // facing you, the flat drawing
      expect(html).toContain('d="' + botBoxPath(botFace(botFaceGeo(look), BOT_FACE_REST).eyes[0]) + '"');
      expect(html).not.toContain('<img');
      expect(html).not.toContain('filter=');
      expect(html).not.toMatch(/preserve-3d|perspective|rotateY/);
    }
  });

  it('paints the body by its finish: no filter when plain, the page\'s soft or fuzz filter otherwise', () => {
    const look = botAvatarLook('circle', '#2E8EFF');
    expect(botSolidHtml({ look, middle: 50, id: 'c', finish: 'plain' })).not.toContain('filter=');
    expect(botSolidHtml({ look, middle: 50, id: 'c', finish: 'soft' })).toContain('filter="url(#ab-bot-soft)"');
    expect(botSolidHtml({ look, middle: 50, id: 'c', finish: 'fuzz' })).toContain('filter="url(#ab-bot-fuzz)"');
  });

  it('rings the eyes and the happy eyes on a light body', () => {
    const html = botSolidHtml({ look: botAvatarLook('circle', '#F4DFC8'), middle: 50, id: 'c' });
    expect(html.match(/class="ab-bot-eye"[^>]*paint-order="stroke"/g)).toHaveLength(2);
    expect(html.match(/class="ab-bot-ring"/g)).toHaveLength(2);
    expect(botSolidHtml({ look: botAvatarLook('circle', '#2E8EFF'), middle: 50, id: 'c' })).not.toContain('ab-bot-ring');
  });

  it('draws what it wears behind the body and in front, glasses over the eyes', () => {
    const phones = botSolidHtml({ look: botAvatarLook('circle', '#2E8EFF', 'headphones'), middle: 50, id: 'c' });
    const order = ['ab-bot-back', 'ab-bot-skin', 'ab-bot-front', 'ab-bot-face'].map((c) => phones.indexOf(c));
    expect(order.every((at, i) => at > (order[i - 1] ?? -1))).toBe(true);
    const glasses = botSolidHtml({ look: botAvatarLook('circle', '#2E8EFF', 'glasses'), middle: 50, id: 'c' });
    expect(glasses.indexOf('ab-bot-face')).toBeLessThan(glasses.indexOf('ab-bot-front'));
    expect(glasses).not.toContain('ab-bot-back');
  });

  it('draws a body with moving parts as its hull over each part', () => {
    const look = botAvatarLook('cat', '#2E8EFF');
    const html = botSolidHtml({ look, middle: look.middle, id: 'c' });
    expect(html.match(/class="ab-bot-part ab-bot-part-ear-[lr]"/g)).toHaveLength(2);
    expect(html).toContain('d="' + look.parts!.hull + '"');
    expect(html.indexOf('ab-bot-part')).toBeLessThan(html.indexOf('ab-bot-hull'));
  });

  it('finds the face to move, and none on a picture', () => {
    const doc = new DOMParser().parseFromString('<div>' + botSolidHtml({ look: botAvatarLook('circle', '#F4DFC8'), middle: 50, id: 'c' }) + '</div>', 'text/html');
    const nodes = faceNodes(doc.body)!;
    expect(nodes.eyes).toHaveLength(2);
    expect(nodes.smiles).toHaveLength(2);
    expect(nodes.rings).toHaveLength(2);
    expect(nodes.ring).toBeGreaterThan(0);
    const photo = new DOMParser().parseFromString('<div>' + botSolidHtml({ look: botAvatarLook('circle', '#F4DFC8'), middle: 50, id: 'c', photo: 'data:image/jpeg;base64,AAAA' }) + '</div>', 'text/html');
    expect(faceNodes(photo.body)).toBeNull();
  });

  it('closes the eyes in a smile for AppuBot itself', () => {
    const look = botAvatarLook('circle', '#FF7A1F');
    const html = botSolidHtml({ look, middle: 50, id: 'c', pose: { ...BOT_FACE_REST, happy: 1 } });
    expect(html.match(/class="ab-bot-eye"[^>]*opacity="0"/g)).toHaveLength(2);
    expect(html.match(/class="ab-bot-smile"[^>]*opacity="1"/g)).toHaveLength(2);
  });

  it('draws a picture round, with no face over it', () => {
    const html = botSolidHtml({ look: botAvatarLook('circle', '#FF7A1F'), middle: 50, id: 'c', photo: 'data:image/jpeg;base64,AAAA"x' });
    expect(html).toContain('<span class="ab-bot-photo"><img src="data:image/jpeg;base64,AAAA&#34;x"');
    expect(html).not.toContain('ab-bot-skin');
    expect(html).not.toContain('ab-bot-eye');
  });
});
