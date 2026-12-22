/**
 * The bot avatar as markup: the app's BotAvatar.tsx and the agent cursor's overlay page (main/electron/agentCursorPage.ts)
 * both draw this, so the bot on the screen is the one in the app. Pure TS on purpose (tsconfig.node.json includes it).
 *
 * The body is one soft shape in the bot's tones (chat-core botSkinSvg, in the finish its size asks for: botFinish) and
 * never changes as the head turns; the face (both eyes, and the happy eyes' arcs) is drawn over it, cut to it, where
 * chat-core's botFace puts it: painted on a sphere under the body's front, so as the head turns the eyes slide round
 * toward the body's edge and narrow there (chat-core botRig.ts). BotAvatar.tsx moves it by rewriting those few paths
 * each frame while it moves (chat-core botFaceDraw); the body's own motion (the hops, the squash, collapsing into the
 * dots) is CSS on the layers round it.
 *
 * Layers (each its own element, so the CSS motion moves each with transforms alone, which the compositor runs off the
 * main thread): .ab-bot-fill › joy › act › body › tilt › morph › turn › .ab-bot-shape, and in it, back to front: what
 * it wears behind (.ab-bot-back), its moving parts (chat-core BOT_PARTS: a cat's ears, a robot's antenna; each a
 * .ab-bot-part layer that turns round the part's pivot), its body (.ab-bot-skin), what it wears in front (.ab-bot-front)
 * and its face (.ab-bot-face: in .ab-bot-look each .ab-bot-eye and .ab-bot-smile; glasses go over the face). The body
 * and the face are svgs of their own so the eyes moving never repaints the body's filter. Beside the shape, the plain
 * dot and the three dots it collapses into while thinking. A picture (a photo character) is drawn as a round photo
 * instead, with no face.
 */
import {
  BOT_DOTS, BOT_FACE_REST, botBoxPath, botFace, botFaceGeo, botRingAttrs, botSkinDefs, botSkinSvg, botSmilePath, botWearSvg,
  type BotAvatarLook, type BotFaceNodes, type BotFacePose, type BotFaceView, type BotFinish,
} from '@appubot/chat-core';

const n = (v: number) => String(+v.toFixed(3));
const attr = (v: string) => v.replace(/[&"<>']/g, (c) => '&#' + c.charCodeAt(0) + ';');

/** A round dot, its middle at (x, y). */
const disc = (cls: string, x: number, y: number, r: number, fill: string, extra = '') =>
  '<span class="' + cls + '" style="left:' + n(x - r) + 'px;top:' + n(y - r) + 'px;width:' + n(2 * r) + 'px;height:' + n(2 * r) + 'px;background:' + attr(fill) + extra + '"></span>';

/** The face's drawing: each eye and each happy eye's arc (on a light body, ringed in a deeper tone of it), as botFace puts them. */
function faceSvg(look: BotAvatarLook, view: BotFaceView): string {
  const ring = look.ring;
  const eyes = view.eyes.map((e) => '<path class="ab-bot-eye" d="' + botBoxPath(e) + '" fill="' + attr(look.eye) + '"' + botRingAttrs(look) + ' opacity="' + n(view.open) + '"/>').join('');
  const arc = (cls: string, s: BotFaceView['smiles'][number], paint: string, w: number) => '<path class="' + cls + '" d="' + botSmilePath(s) + '" fill="none" ' + paint + ' stroke-width="' + n(w) + '" stroke-linecap="round" opacity="' + n(s.o) + '"/>';
  const rings = ring ? view.smiles.map((s) => arc('ab-bot-ring', s, 'stroke="' + attr(ring.color) + '" stroke-opacity="' + ring.opacity + '"', s.w + ring.width)).join('') : '';
  const smiles = view.smiles.map((s) => arc('ab-bot-smile', s, 'stroke="' + attr(look.eye) + '"', s.w)).join('');
  return '<g class="ab-bot-look"' + (ring ? ' data-ring="' + n(ring.width) + '"' : '') + '>' + eyes + rings + smiles + '</g>';
}

const svg = (cls: string, inner: string) => '<svg class="ab-bot-svg ' + cls + '" viewBox="0 0 100 100" width="100" height="100" overflow="visible" aria-hidden="true">' + inner + '</svg>';

/**
 * The inside of an avatar's 100×100 stage (above). middle is the body's middle (chat-core botAvatarLook's), which
 * everything turns round. id names its gradients and cuts (unique on the page). pose: the face's pose to draw (facing
 * you by default). finish: how the body is painted (chat-core botFinish; the soft and fuzz finishes need the page to
 * hold chat-core's botFilterDefs). photo: a picture's URL, drawn round in place of the body and face.
 */
export function botSolidHtml(o: { look: BotAvatarLook; middle: number; id: string; pose?: BotFacePose; photo?: string; finish?: BotFinish }): string {
  const { look, middle } = o;
  const id = attr(o.id);
  const finish = o.finish ?? 'plain';
  const fill = look.fill[1];
  let shape: string;
  if (o.photo) {
    shape = '<span class="ab-bot-shape"><span class="ab-bot-photo"><img src="' + attr(o.photo) + '" alt="" draggable="false"></span></span>';
  } else {
    const view = botFace(botFaceGeo(look), o.pose ?? BOT_FACE_REST);
    const cut = (cid: string, d: string) => '<clipPath id="' + cid + '"><path d="' + attr(d) + '"/></clipPath>';
    const parts = (look.parts?.parts ?? []).map((p, i) => '<span class="ab-bot-part ab-bot-part-' + i + ' ab-bot-part-' + p.name + '" style="transform-origin:' + n(p.x) + 'px ' + n(p.y) + 'px">'
      + svg('ab-bot-skin', '<defs>' + cut(id + '-p' + i, p.d) + '</defs>' + botSkinSvg(look, id, finish, { d: p.d, clip: id + '-p' + i })) + '</span>').join('');
    const hull = look.parts ? look.parts.hull : look.body;
    const wear = look.wear;
    const front = wear?.front.length ? svg('ab-bot-front', botWearSvg(wear.front, id + '-f', finish)) : '';
    const face = svg('ab-bot-face', '<g clip-path="url(#' + id + ')">' + faceSvg(look, view) + '</g>');
    shape = '<span class="ab-bot-shape" data-finish="' + finish + '">'
      + (wear?.back.length ? svg('ab-bot-back', botWearSvg(wear.back, id + '-k', finish)) : '')
      + parts
      + svg('ab-bot-skin ab-bot-hull', '<defs>' + botSkinDefs(look, id) + (look.parts && hull ? cut(id + '-h', hull) : '') + '</defs>'
        + (hull ? botSkinSvg(look, id, finish, look.parts ? { d: hull, clip: id + '-h' } : {}) : ''))
      + (wear?.overEyes ? face + front : front + face)
      + '</span>';
  }
  const dots = [-1, 0, 1].map((k) => {
    const x = 50 + k * BOT_DOTS.gap;
    const r = BOT_DOTS.r;
    return '<span class="' + (k ? 'ab-bot-side' : 'ab-bot-mid') + '" style="left:' + n(x - r) + 'px;top:' + n(middle - r) + 'px;width:' + n(2 * r) + 'px;height:' + n(2 * r) + 'px">'
      + disc('ab-bot-dot ab-bot-dot-' + (k + 1), r, r, r, fill) + '</span>';
  }).join('');
  return '<span class="ab-bot-fill" style="translate:0 ' + n(50 - middle) + 'px"><span class="ab-bot-joy"><span class="ab-bot-act"><span class="ab-bot-body"><span class="ab-bot-tilt">'
    + '<span class="ab-bot-morph" style="transform-origin:50px ' + n(middle) + 'px">'
    + '<span class="ab-bot-turn">' + shape + '</span>'
    + disc('ab-bot-core', 50, middle, BOT_DOTS.r / BOT_DOTS.scale, fill)
    + '</span>'
    + '<span class="ab-bot-dots">' + dots + '</span>'
    + '</span></span></span></span></span>';
}

/** The face's paths in a drawn avatar, to move it (chat-core botFaceDraw); null for a picture. */
export function faceNodes(root: ParentNode): BotFaceNodes | null {
  const look = root.querySelector('.ab-bot-look');
  if (!look) return null;
  return {
    eyes: Array.from(root.querySelectorAll('.ab-bot-eye')), smiles: Array.from(root.querySelectorAll('.ab-bot-smile')),
    rings: Array.from(root.querySelectorAll('.ab-bot-ring')), ring: Number(look.getAttribute('data-ring')) || 0, last: [],
  };
}
