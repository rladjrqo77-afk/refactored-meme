import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CFG } from './config.js';

/* =========================================================================
   구조 한눈에 보기
   - 반죽 = '높이 지도' 한 장. 잘게 나눈 칸마다 두께를 숫자로 저장하고 그 숫자대로 표면을 올립니다.
     P : 영구 변형(손자국)   E : 탄성 변형(눌렀다 놓으면 되돌아오는 부분)   보이는 두께 = P + E
   - 커터로 찍으면: 모양 안쪽 반죽을 '복사'해서 별도의 조각(작은 높이 지도)을 만들고,
     원래 반죽에서는 그 부분을 0으로 지워 구멍을 냅니다. 조각은 따로 튀어나와 움직입니다.
   - 굽기는 조각에만 적용되고, 남은 반죽은 사라집니다.
   ========================================================================= */

const { W, HH, NX, NY, T, R, PW, PH, OUTLINE_SCALE, OUTLINE_EXAG, BAKE_DUR, GATHER_DUR, RESET_DUR, CUT_H, CUT_T, STEEL } = CFG;
const TEX = W / NX, FLOOR = CFG.FLOOR_RATIO * T, DEPTH = CFG.PRESS_DEPTH * T, RIM = CFG.PRESS_RIM * T;
const OMEGA = 2 * Math.PI * CFG.SPRING_HZ, ZETA = CFG.SPRING_DAMPING, KF = CFG.FINGER_FORCE, CF = 1.8 * Math.sqrt(KF);
const { PEN_R, SPRAY_R, SPRAY_RATE, COOKIE_CURSOR_PX } = CFG, ICING_H = CFG.PEN_HEIGHT * T;
const asset = name => new URL('../assets/' + name, import.meta.url).href;
const N = NX * NY;
const P = new Float32Array(N), P0 = new Float32Array(N), E = new Float32Array(N), V = new Float32Array(N), D = new Float32Array(N);
let Pfrom = null;

/* ---------- 노이즈 ---------- */
let seed = 7;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function hash2(x, y) { const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return h - Math.floor(h); }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, o = 4) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < o; i++) { s += a * vnoise(x * f, y * f); f *= 2.03; a *= 0.5; } return s; }
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const rot2 = (x, y, a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];

/* ---------- 1. 처음 반죽: 사진의 외곽선을 그대로 사용 ---------- */
const NA = 720;                                   // 외곽선을 각도 720개로 기록
const radialData = new Float32Array(NA * 4);       // R: 사진 속 원래 반지름, G: 새 반지름
function buildDough(maskImg, outlineImg) {
  const cv = document.createElement('canvas'); cv.width = NX; cv.height = NY;
  const ctx = cv.getContext('2d');
  ctx.drawImage(maskImg, (W / 2 - PW / 2) / TEX, (HH / 2 - PH / 2) / TEX, PW / TEX, PH / TEX);
  const src = ctx.getImageData(0, 0, NX, NY).data;
  const maskAt = (x, y) => { const i = Math.round((x + W / 2) / TEX - 0.5), r = Math.round((HH / 2 - y) / TEX - 0.5);
    return (i < 0 || r < 0 || i >= NX || r >= NY) ? 0 : src[(r * NX + i) * 4]; };
  // (1) 사진 반죽의 원래 외곽선 반지름 (바깥에서 안으로 훑어 첫 반죽 지점)
  const rOld = new Float64Array(NA);
  for (let a = 0; a < NA; a++) {
    const th = (a / NA) * Math.PI * 2 - Math.PI, cx = Math.cos(th), cy = Math.sin(th);
    let r = 1.6; while (r > 0.05 && maskAt(cx * r, cy * r) < 128) r -= TEX * 0.5;
    rOld[a] = r;
  }
  // 외곽선 이미지(흰색 = 반죽)를 각도별 반지름으로 읽기
  const radialOf = img => {
    const c2 = document.createElement('canvas'); c2.width = NX; c2.height = NY;
    const x2 = c2.getContext('2d', { willReadFrequently: true });
    x2.drawImage(img, (W / 2 - PW / 2) / TEX, (HH / 2 - PH / 2) / TEX, PW / TEX, PH / TEX);
    const d2 = x2.getImageData(0, 0, NX, NY).data;
    const at = (x, y) => { const i = Math.round((x + W / 2) / TEX - 0.5), r = Math.round((HH / 2 - y) / TEX - 0.5);
      return (i < 0 || r < 0 || i >= NX || r >= NY) ? 0 : d2[(r * NX + i) * 4]; };
    const out = new Float64Array(NA);
    for (let a = 0; a < NA; a++) {
      const th = (a / NA) * Math.PI * 2 - Math.PI, cx = Math.cos(th), cy = Math.sin(th);
      let r = 1.75; while (r > 0.05 && at(cx * r, cy * r) < 128) r -= TEX * 0.5;
      out[a] = r;
    }
    const sm = new Float64Array(NA);                       // 손그림의 미세한 떨림 정리
    for (let a = 0; a < NA; a++) { let t = 0; for (let k = -4; k <= 4; k++) t += out[(a + k + NA) % NA]; sm[a] = t / 9; }
    return sm;
  };
  // (2) 전체 비율만 남긴 매끈한 타원 (저주파 성분만)
  const rs = new Float64Array(NA);
  for (let k = 0; k <= 4; k++) {
    let re = 0, im = 0;
    for (let a = 0; a < NA; a++) { const t = (a / NA) * Math.PI * 2 * k; re += rOld[a] * Math.cos(t); im += rOld[a] * Math.sin(t); }
    re /= NA; im /= NA;
    for (let a = 0; a < NA; a++) { const t = (a / NA) * Math.PI * 2 * k; rs[a] += (k ? 2 : 1) * (re * Math.cos(t) + im * Math.sin(t)); }
  }
  // (3) 레퍼런스 반죽 사진의 불규칙한 외곽선 굴곡을 1.25배로 얹고, 잔물결을 조금 더함
  const DEV = [0.0189,0.0144,0.01,0.0036,-0.0021,-0.0069,-0.014,-0.0186,-0.0217,-0.0262,-0.0287,-0.0306,-0.033,-0.0348,-0.0365,-0.0362,-0.0354,-0.033,-0.029,-0.0239,-0.0188,-0.0136,-0.0083,-0.0014,0.0061,0.0131,0.0203,0.027,0.0313,0.0372,0.0406,0.0436,0.0467,0.0478,0.0489,0.0496,0.0494,0.0486,0.0479,0.0452,0.0436,0.0414,0.0394,0.0368,0.0353,0.035,0.0346,0.0333,0.0325,0.0307,0.0262,0.0239,0.0189,0.0123,0.0057,-0.0027,-0.0104,-0.0171,-0.0227,-0.0266,-0.0289,-0.0305,-0.031,-0.0309,-0.0314,-0.0312,-0.0304,-0.0308,-0.0288,-0.0268,-0.0247,-0.0232,-0.0205,-0.0177,-0.0143,-0.012,-0.0097,-0.0061,-0.0031,-0.0007,0.0036,0.0061,0.0098,0.0124,0.0156,0.0182,0.0203,0.0223,0.0243,0.0258,0.0259,0.0273,0.0275,0.0263,0.025,0.0258,0.0232,0.0225,0.0198,0.0178,0.0157,0.0135,0.012,0.0105,0.0089,0.0072,0.0055,0.0045,0.0034,0.0022,0.0018,0.0005,-0.0001,-0.0007,-0.0014,-0.0014,-0.0021,-0.0023,-0.0024,-0.0026,-0.0029,-0.0025,-0.0029,-0.0026,-0.0023,-0.0022,-0.0013,-0.0052,-0.006,-0.0077,-0.0103,-0.0098,-0.011,-0.0123,-0.0137,-0.0127,-0.0126,-0.0118,-0.0094,-0.0088,-0.0065,-0.0052,-0.0031,-0.0003,0.0016,0.0043,0.0069,0.0094,0.0101,0.0124,0.0129,0.0141,0.0144,0.0155,0.0155,0.0163,0.017,0.0176,0.0181,0.0185,0.0187,0.0189,0.0189,0.0197,0.0194,0.0199,0.0204,0.0206,0.0199,0.0199,0.0207,0.0205,0.0202,0.0197,0.02,0.0193,0.0193,0.0192,0.0181,0.0178,0.0173,0.0167,0.016,0.0161,0.0133,0.0122,0.0084,0.007,0.0047,0.004,0.0032,0.0032,0.0022,0.0037,0.0042,0.0046,0.0031,0.0024,0.0007,-0.0002,-0.0012,-0.0024,-0.0036,-0.0049,-0.0064,-0.0079,-0.0112,-0.0146,-0.0172,-0.0208,-0.0236,-0.0264,-0.0293,-0.0323,-0.0362,-0.0368,-0.04,-0.0416,-0.0425,-0.0458,-0.0468,-0.0495,-0.0506,-0.0518,-0.053,-0.0543,-0.0557,-0.0563,-0.0555,-0.0562,-0.0555,-0.0548,-0.0519,-0.0514,-0.0502,-0.049,-0.0479,-0.0447,-0.0437,-0.0435,-0.0441,-0.044,-0.044,-0.044,-0.044,-0.0434,-0.0434,-0.0429,-0.0423,-0.0418,-0.0407,-0.0402,-0.0391,-0.0381,-0.037,-0.0353,-0.0337,-0.0321,-0.0305,-0.029,-0.0268,-0.0246,-0.0225,-0.0198,-0.0171,-0.0144,-0.0118,-0.0098,-0.0103,-0.0103,-0.0102,-0.0113,-0.0112,-0.0117,-0.0128,-0.0139,-0.0143,-0.0147,-0.0151,-0.0161,-0.0171,-0.0168,-0.0183,-0.0192,-0.0188,-0.0196,-0.0187,-0.0177,-0.015,-0.0128,-0.009,-0.0062,-0.0018,0.0021,0.0054,0.0093,0.0121,0.0143,0.016,0.0167,0.0163,0.0165,0.0156,0.0148,0.0135,0.0117,0.0111,0.0105,0.0105,0.0132,0.0143,0.0176,0.022,0.0243,0.0282,0.0306,0.033,0.0355,0.037,0.0401,0.0417,0.0438,0.0455,0.0478,0.0506,0.0534,0.0548,0.0573,0.0588,0.0619,0.0635,0.0657,0.0674,0.0687,0.0701,0.0706,0.0721,0.0726,0.0738,0.0735,0.0737,0.0741,0.0735,0.074,0.0746,0.0747,0.0744,0.0747,0.0731,0.0725,0.0715,0.0701,0.0693,0.067,0.0644,0.0628,0.0607,0.0573,0.0544,0.0512,0.0484,0.0477,0.0466,0.0461,0.0471,0.0477,0.0469,0.0461,0.0444,0.0423,0.0388,0.0348,0.0309,0.0261,0.0213,0.0166,0.0119,0.0063,0.0017,-0.0028,-0.0083,-0.0132,-0.0181,-0.0229,-0.0297,-0.0375,-0.0438,-0.0525,-0.0602,-0.0679,-0.0751,-0.0817,-0.0888,-0.0949,-0.1009,-0.1028,-0.1046,-0.1054,-0.1056,-0.1047,-0.1032,-0.1011,-0.0974,-0.0953,-0.0914,-0.0875,-0.0836,-0.0795,-0.0754,-0.0713,-0.0665,-0.0632,-0.0594,-0.0566,-0.0532,-0.0503,-0.0484,-0.0453,-0.0439,-0.0419,-0.0393,-0.0366,-0.0349,-0.0339,-0.0316,-0.0316,-0.0304,-0.0303,-0.029,-0.0289,-0.027,-0.0268,-0.0254,-0.0252,-0.0261,-0.0246,-0.0249,-0.024,-0.0243,-0.0221,-0.0218,-0.0208,-0.0192,-0.0188,-0.0159,-0.0148,-0.0125,-0.0114,-0.0104,-0.008,-0.0069,-0.0064,-0.0053,-0.0042,-0.0037,-0.0046,-0.0042,-0.0051,-0.0074,-0.0097,-0.0121,-0.0145,-0.0177,-0.0216,-0.0249,-0.0303,-0.0316,-0.033,-0.0344,-0.0352,-0.0367,-0.0354,-0.0363,-0.0373,-0.0361,-0.0371,-0.036,-0.0342,-0.0332,-0.0315,-0.0305,-0.0289,-0.0258,-0.0219,-0.0189,-0.0135,-0.0082,-0.003,0.0015,0.006,0.012,0.0171,0.0207,0.025,0.0284,0.0326,0.0368,0.0401,0.0425,0.0448,0.0471,0.0493,0.0497,0.0525,0.0528,0.053,0.0539,0.0547,0.0554,0.0551,0.0556,0.0568,0.0571,0.0573,0.0582,0.0581,0.0588,0.0593,0.0589,0.0592,0.0594,0.0604,0.0603,0.0602,0.0607,0.0603,0.0607,0.0609,0.0601,0.0583,0.0581,0.0587,0.0583,0.0595,0.0588,0.0589,0.0588,0.0578,0.0575,0.057,0.0565,0.0558,0.055,0.0541,0.0539,0.0527,0.0514,0.0508,0.0502,0.0494,0.0476,0.0466,0.0454,0.045,0.0437,0.0422,0.0415,0.0398,0.0388,0.0378,0.0358,0.0345,0.0332,0.0325,0.031,0.0293,0.0284,0.0266,0.0255,0.0243,0.0222,0.0209,0.0203,0.0187,0.0172,0.0155,0.0145,0.0135,0.0116,0.0105,0.0093,0.0088,0.0074,0.006,0.0053,0.0037,0.0029,0.002,0.0011,0.0001,-0.0002,-0.0013,-0.0017,-0.0022,-0.0027,-0.0033,-0.0038,-0.0038,-0.0044,-0.0045,-0.0045,-0.0046,-0.0047,-0.0042,-0.0044,-0.0039,-0.0035,-0.0024,-0.0021,-0.001,-0.0021,-0.0052,-0.0096,-0.0134,-0.0171,-0.0221,-0.0258,-0.0307,-0.035,-0.0386,-0.0428,-0.0457,-0.0492,-0.0508,-0.0536,-0.0539,-0.0541,-0.055,-0.0547,-0.0531,-0.0478,-0.0402,-0.0344,-0.0305,-0.0278,-0.0264,-0.0237,-0.024,-0.0237,-0.0222,-0.0219,-0.021,-0.0206,-0.0214,-0.0204,-0.0212,-0.0219,-0.022,-0.0209,-0.0198,-0.0204,-0.022,-0.0203,-0.0207,-0.0212,-0.0205,-0.0214,-0.0211,-0.0219,-0.0216,-0.0223,-0.0235,-0.0231,-0.0237,-0.0242,-0.0231,-0.0236,-0.024,-0.0238,-0.023,-0.0227,-0.0214,-0.0215,-0.0201,-0.0186,-0.017,-0.017,-0.0153,-0.0157,-0.0145,-0.0147,-0.0134,-0.012,-0.0126,-0.0146,-0.0151,-0.017,-0.0189,-0.0191,-0.0188,-0.0155,-0.0111,-0.0057,-0.0012,0.0024,0.0065,0.0101,0.0134,0.0176,0.0205,0.0229,0.0244,0.0269,0.029,0.0307,0.0319,0.0298,0.0283,0.0268,0.0254,0.0246,0.0233,0.0226,0.0219,0.0214,0.0209,0.0204,0.0201,0.0203,0.0205];
  const EXAG = OUTLINE_EXAG;
  seed = 31;
  const wob = [];
  for (let k = 0; k < 4; k++) wob.push([9 + Math.floor(rand() * 12), 0.004 + 0.005 * rand(), rand() * 6.283]);
  let rNew = new Float64Array(NA);
  for (let a = 0; a < NA; a++) {
    const th = (a / NA) * Math.PI * 2;
    let w = 0; for (const [k, amp, ph] of wob) w += amp * Math.sin(k * th + ph);
    rNew[a] = rs[a] * (0.995 + EXAG * DEV[a] + w);
  }
  if (outlineImg) rNew = radialOf(outlineImg);   // ★ 외곽선 이미지가 있으면 그 모양을 그대로 사용
  for (let a = 0; a < NA; a++) rNew[a] *= OUTLINE_SCALE;
  for (let a = 0; a < NA; a++) { radialData[a * 4] = rOld[a]; radialData[a * 4 + 1] = rNew[a]; radialData[a * 4 + 3] = 1; }
  // (4) 새 외곽선으로 반죽 마스크 그리기
  ctx.clearRect(0, 0, NX, NY); ctx.fillStyle = '#fff'; ctx.beginPath();
  for (let a = 0; a < NA; a++) {
    const th = (a / NA) * Math.PI * 2 - Math.PI, x = Math.cos(th) * rNew[a], y = Math.sin(th) * rNew[a];
    const px = (x + W / 2) / TEX, py = (HH / 2 - y) / TEX; a ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.closePath(); ctx.fill();
  const img = ctx.getImageData(0, 0, NX, NY).data;
  const inside = new Uint8Array(N), gIn = new Float64Array(N), gOut = new Float64Array(N);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i, a = img[((NY - 1 - j) * NX + i) * 4];      // 마스크 밝기(흰색 = 반죽)
    inside[k] = a > 127 ? 1 : 0; gIn[k] = inside[k] ? 0 : 1e20; gOut[k] = inside[k] ? 1e20 : 0;
  }
  edt(gIn, NX, NY); edt(gOut, NX, NY);
  for (let j = 0; j < NY; j++) {
    const y = (j + 0.5) * TEX - HH / 2;
    for (let i = 0; i < NX; i++) {
      const k = j * NX + i, x = (i + 0.5) * TEX - W / 2;
      const d = inside[k] ? (Math.sqrt(gOut[k]) - 0.5) * TEX : 0;          // 가장자리까지 거리
      let h = 0;
      if (d > 0) {
        const t = Math.min(1, d / 0.09);
        const prof = Math.pow(Math.sin(t * Math.PI / 2), 0.55);
        const roll = 0.2 * Math.exp(-(((d - 0.045) / 0.03) ** 2));           // 말려 올라간 도톰한 테두리
        h = T * prof * (1 + roll + 0.04 * (fbm(x * 2 + 3, y * 2 + 1, 3) - 0.5));
      }
      if (i < 3 || j < 3 || i > NX - 4 || j > NY - 4) h = 0;
      P0[k] = h;
    }
  }
}

/* ---------- 변경 영역 관리 ---------- */
const dirty = { i0: 1e9, i1: -1, j0: 1e9, j1: -1 };
function markDirty(i0, i1, j0, j1) {
  dirty.i0 = Math.max(0, Math.min(dirty.i0, i0)); dirty.i1 = Math.min(NX - 1, Math.max(dirty.i1, i1));
  dirty.j0 = Math.max(0, Math.min(dirty.j0, j0)); dirty.j1 = Math.min(NY - 1, Math.max(dirty.j1, j1));
}
const ebox = { on: false, i0: 0, i1: 0, j0: 0, j1: 0 };
function growE(i0, i1, j0, j1) {
  i0 = Math.max(0, i0); j0 = Math.max(0, j0); i1 = Math.min(NX - 1, i1); j1 = Math.min(NY - 1, j1);
  if (!ebox.on) Object.assign(ebox, { on: true, i0, i1, j0, j1 });
  else { ebox.i0 = Math.min(ebox.i0, i0); ebox.i1 = Math.max(ebox.i1, i1); ebox.j0 = Math.min(ebox.j0, j0); ebox.j1 = Math.max(ebox.j1, j1); }
}
const w2t = (x, y) => [(x + W / 2) / TEX - 0.5, (y + HH / 2) / TEX - 0.5];
const presence = p => smooth(0.1 * T, 0.5 * T, p);
function sampleArr(A, x, y) {
  let [fi, fj] = w2t(x, y);
  if (fi < 0 || fj < 0 || fi >= NX - 1 || fj >= NY - 1) return 0;
  const a = Math.floor(fi), b = Math.floor(fj), u = fi - a, v = fj - b, o = b * NX + a;
  return (A[o] * (1 - u) + A[o + 1] * u) * (1 - v) + (A[o + NX] * (1 - u) + A[o + NX + 1] * u) * v;
}
const sampleD = (x, y) => sampleArr(D, x, y);

/* ---------- 2. 누르기 ---------- */
function carve(x, y, rad, strength, dx = 0, dy = 0, bow = 0) {
  if (strength <= 0) return;
  const [ci, cj] = w2t(x, y), Rt = rad / TEX, ext = Math.ceil(2.4 * Rt);
  const i0 = Math.max(1, Math.floor(ci - ext)), i1 = Math.min(NX - 2, Math.ceil(ci + ext));
  const j0 = Math.max(1, Math.floor(cj - ext)), j1 = Math.min(NY - 2, Math.ceil(cj + ext));
  let removed = 0;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const r = Math.hypot(i - ci, j - cj) / Rt; if (r > 1.7) continue;
    const k = j * NX + i, p = P[k]; if (p <= FLOOR) continue;
    const w = Math.exp(-1.8 * Math.pow(r, 2.4));
    const d = (p - FLOOR) * Math.min(1, strength * w); P[k] = p - d; removed += d;
  }
  if (removed <= 0) return;
  const ml = Math.hypot(dx, dy) || 1, ux = dx / ml, uy = dy / ml;
  const ring = (i, j) => {
    const ddx = i - ci, ddy = j - cj, rr = Math.hypot(ddx, ddy), r = rr / Rt;
    if (r < 0.7 || r > 2.4) return 0;
    const cos = rr > 0 ? (ddx * ux + ddy * uy) / rr : 0;
    return Math.exp(-(((r - 1.4) / 0.38) ** 2)) * Math.max(0, 1 + bow * cos);
  };
  let sum = 0;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (P[j * NX + i] > 0.15 * T) sum += ring(i, j);
  if (sum > 0) {
    const f = removed * 0.82 / sum;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = j * NX + i; if (P[k] > 0.15 * T) P[k] += f * ring(i, j); }
  }
  markDirty(i0, i1, j0, j1);
}

/* ---------- 3. 끌기 ---------- */
let tmpBuf = new Float32Array(1);
function smudge(x, y, dx, dy, rad, amt = 0.62) {
  const [ci, cj] = w2t(x, y), Rt = rad / TEX, di = dx / TEX, dj = dy / TEX;
  const ext = Math.ceil(1.7 * Rt + Math.hypot(di, dj) + 3);
  const i0 = Math.max(1, Math.floor(ci - ext)), i1 = Math.min(NX - 2, Math.ceil(ci + ext));
  const j0 = Math.max(1, Math.floor(cj - ext)), j1 = Math.min(NY - 2, Math.ceil(cj + ext));
  const bw = i1 - i0 + 1, bh = j1 - j0 + 1;
  if (tmpBuf.length < bw * bh) tmpBuf = new Float32Array(bw * bh);
  for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) tmpBuf[j * bw + i] = P[(j + j0) * NX + i + i0];
  const samp = (fi, fj) => {
    fi = Math.min(bw - 1.001, Math.max(0, fi)); fj = Math.min(bh - 1.001, Math.max(0, fj));
    const a = Math.floor(fi), b = Math.floor(fj), u = fi - a, v = fj - b, o = b * bw + a;
    return (tmpBuf[o] * (1 - u) + tmpBuf[o + 1] * u) * (1 - v) + (tmpBuf[o + bw] * (1 - u) + tmpBuf[o + bw + 1] * u) * v;
  };
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const r = Math.hypot(i - ci, j - cj) / Rt; if (r > 1.7) continue;
    const w = amt * Math.exp(-2 * r * r), k = j * NX + i;
    P[k] += (samp(i - i0 - di, j - j0 - dj) - P[k]) * w;
  }
  markDirty(i0, i1, j0, j1);
}

/* ---------- 3-1. 바깥으로 밀어내기: 가장자리 근처를 누르면 테두리가 밀려나 모양이 바뀜 ---------- */
function pushRadial(x, y, rad, amt) {
  if (amt <= 0) return;
  const [ci, cj] = w2t(x, y), Rt = rad / TEX, ext = Math.ceil(2.5 * Rt + amt * Rt + 3);
  const i0 = Math.max(1, Math.floor(ci - ext)), i1 = Math.min(NX - 2, Math.ceil(ci + ext));
  const j0 = Math.max(1, Math.floor(cj - ext)), j1 = Math.min(NY - 2, Math.ceil(cj + ext));
  const bw = i1 - i0 + 1, bh = j1 - j0 + 1;
  if (tmpBuf.length < bw * bh) tmpBuf = new Float32Array(bw * bh);
  for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) tmpBuf[j * bw + i] = P[(j + j0) * NX + i + i0];
  const samp = (fi, fj) => {
    fi = Math.min(bw - 1.001, Math.max(0, fi)); fj = Math.min(bh - 1.001, Math.max(0, fj));
    const a = Math.floor(fi), b = Math.floor(fj), u = fi - a, v = fj - b, o = b * bw + a;
    return (tmpBuf[o] * (1 - u) + tmpBuf[o + 1] * u) * (1 - v) + (tmpBuf[o + bw] * (1 - u) + tmpBuf[o + bw + 1] * u) * v;
  };
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const dx = i - ci, dy = j - cj, rr = Math.hypot(dx, dy), r = rr / Rt;
    if (r > 2.5 || rr < 1e-3) continue;
    const m = amt * Rt * 1.2 * r * Math.exp(-0.7 * r * r);
    P[j * NX + i] = samp(i - i0 - dx / rr * m, j - j0 - dy / rr * m);
  }
  markDirty(i0, i1, j0, j1);
}

/* ---------- 4. 탄성 (암시적 스프링: 느린 프레임에서도 안정) ---------- */
const finger = { down: false, x: 0, y: 0, tx: 0, ty: 0, a: 0, over: false };
function simulateElastic(dt) {
  if (!ebox.on) return;
  const forcing = finger.down && mode === 'touch';
  let fi = 0, fj = 0; const Rt = R / TEX, rmax2 = (2.4 * Rt) ** 2;
  if (forcing) { [fi, fj] = w2t(finger.x, finger.y); growE(Math.floor(fi - 2.5 * Rt), Math.ceil(fi + 2.5 * Rt), Math.floor(fj - 2.5 * Rt), Math.ceil(fj + 2.5 * Rt)); }
  const { i0, i1, j0, j1 } = ebox, w2 = OMEGA * OMEGA, c = 2 * ZETA * OMEGA, a = finger.a;
  const sub = Math.min(4, Math.max(1, Math.ceil(dt * 120))), h = dt / sub;
  let maxAbs = 0;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = j * NX + i; let e = E[k], v = V[k], wf = 0, target = 0;
    if (forcing) {
      const ddx = i - fi, ddy = j - fj, r2 = ddx * ddx + ddy * ddy;
      if (r2 < rmax2) {
        const r = Math.sqrt(r2) / Rt;
        wf = Math.exp(-((r / 1.9) ** 4));
        target = (-DEPTH * Math.exp(-1.8 * Math.pow(r, 2.4)) + RIM * Math.exp(-(((r - 1.45) / 0.42) ** 2))) * a * presence(P[k]);
      }
    }
    const kk = w2 + wf * KF, cc = c + wf * CF, ff = wf * KF * target, den = 1 + h * cc + h * h * kk;
    for (let s = 0; s < sub; s++) { v = (v + h * (ff - kk * e)) / den; e += h * v; }
    E[k] = e; V[k] = v;
    const m = Math.abs(e) + Math.abs(v) * 0.05; if (m > maxAbs) maxAbs = m;
  }
  markDirty(i0, i1, j0, j1);
  if (!forcing && maxAbs < 2e-5) {
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = j * NX + i; E[k] = 0; V[k] = 0; }
    ebox.on = false;
  }
}

/* ---------- 5. 쿠키 커터 모양 ---------- */
const CW = 576, CH = 320;                      // 커터 마스크 해상도
const CUTW = 0.5625, CUTH = 0.3125, CPX = CUTW / CW;
const SDF_RANGE = 0.04, WALL = 0.0046;
const sdfTexData = new Uint8Array(CW * CH * 4);
let SDF = null, LABEL = null, COMPS = [];       // 현재 선택된 커터
let cutterGroup = null;
const shapeCache = {};

// 꽃별 로고(logo.png)의 도형 좌표를 그대로 옮긴 커터 — ㄲ: ㄱ 블록 두 개 / ㅂ: 사선 홈 + 동그란 구멍
const LOGO = {
  kk: { box: [92, 96, 834, 704], polys: [[[92,96],[444,96],[444,704],[218,704],[218,312],[92,312]], [[482,96],[834,96],[834,704],[607,704],[607,312],[482,312]]], holes: [] },
  b:  { box: [899, 96, 1507, 704], polys: [[[899,96],[1275,282],[1275,96],[1507,96],[1507,704],[899,704]]], holes: [[1203, 490, 97.5]] }
};
function drawLogoPart(ctx, part) {
  const [x0, y0, x1, y1] = part.box, sc = Math.min(500 / (x1 - x0), 250 / (y1 - y0));
  ctx.save();
  ctx.translate(288, 160); ctx.scale(sc, sc); ctx.translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  ctx.lineJoin = 'round'; ctx.lineWidth = 7 / sc;                    // 실제 커터처럼 모서리만 아주 살짝 둥글게
  for (const poly of part.polys) {
    ctx.beginPath(); poly.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath(); ctx.fill(); ctx.stroke();
  }
  ctx.globalCompositeOperation = 'destination-out';
  for (const [cx, cy, r] of part.holes) { ctx.beginPath(); ctx.arc(cx, cy, r + 3.5 / sc, 0, Math.PI * 2); ctx.fill(); }
  ctx.restore();
}
const SHAPES = {
  kk: ctx => drawLogoPart(ctx, LOGO.kk),
  b: ctx => drawLogoPart(ctx, LOGO.b),
  heart: ctx => {
    ctx.lineWidth = 18; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(288, 268);
    ctx.bezierCurveTo(206, 214, 156, 166, 160, 114);
    ctx.bezierCurveTo(164, 62, 238, 40, 288, 100);
    ctx.bezierCurveTo(338, 40, 412, 62, 416, 114);
    ctx.bezierCurveTo(420, 166, 370, 214, 288, 268);
    ctx.closePath(); ctx.fill(); ctx.stroke();
  },
  flower: ctx => {   // 다섯 꽃잎 꽃 모양
    ctx.beginPath(); ctx.arc(288, 162, 66, 0, Math.PI * 2); ctx.fill();
    for (let k = 0; k < 5; k++) {
      const a = -Math.PI / 2 + k * Math.PI * 2 / 5;
      ctx.beginPath(); ctx.arc(288 + Math.cos(a) * 64, 162 + Math.sin(a) * 64, 55, 0, Math.PI * 2); ctx.fill();
    }
  }
};

function edt1d(f, n, d, v, z) {
  let k = 0; v[0] = 0; z[0] = -1e20; z[1] = 1e20;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = 1e20;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
}
function edt(grid, w, h) {
  const n = Math.max(w, h), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = grid[y * w + x]; edt1d(f, h, d, v, z); for (let y = 0; y < h; y++) grid[y * w + x] = d[y]; }
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = grid[y * w + x]; edt1d(f, w, d, v, z); for (let x = 0; x < w; x++) grid[y * w + x] = d[x]; }
}
// 모양 → 윤곽까지 거리(SDF) + 떨어진 조각 구분(라벨)
function computeShape(drawFn) {
  const cv = document.createElement('canvas'); cv.width = CW; cv.height = CH;
  const ctx = cv.getContext('2d'); ctx.fillStyle = ctx.strokeStyle = '#000'; drawFn(ctx);
  const img = ctx.getImageData(0, 0, CW, CH).data, M = CW * CH;
  const inside = new Uint8Array(M); let count = 0;
  for (let i = 0; i < M; i++) { const a = img[i * 4 + 3], l = (img[i * 4] + img[i * 4 + 1] + img[i * 4 + 2]) / 3; inside[i] = (a > 128 && l < 190) ? 1 : 0; count += inside[i]; }
  if (count < 300) return null;
  const gIn = new Float64Array(M), gOut = new Float64Array(M);
  for (let i = 0; i < M; i++) { gIn[i] = inside[i] ? 0 : 1e20; gOut[i] = inside[i] ? 1e20 : 0; }
  edt(gIn, CW, CH); edt(gOut, CW, CH);
  const sdf = new Float32Array(M);
  for (let i = 0; i < M; i++) sdf[i] = (inside[i] ? Math.sqrt(gOut[i]) - 0.5 : -(Math.sqrt(gIn[i]) - 0.5)) * CPX;
  const tex = new Uint8Array(M * 4);
  for (let j = 0; j < CH; j++) for (let i = 0; i < CW; i++) {
    const s = sdf[(CH - 1 - j) * CW + i], o = (j * CW + i) * 4;
    const val = Math.round((Math.max(-1, Math.min(1, s / SDF_RANGE)) * 0.5 + 0.5) * 255);
    tex[o] = tex[o + 1] = tex[o + 2] = val; tex[o + 3] = 255;
  }
  // 연결된 덩어리마다 번호 붙이기 (ㄲ은 두 덩어리 → 조각 두 개)
  const label = new Int32Array(M), comps = [], stack = new Int32Array(M);
  let id = 0;
  for (let s0 = 0; s0 < M; s0++) {
    if (sdf[s0] <= 0 || label[s0]) continue;
    id++; let sp = 0; stack[sp++] = s0; label[s0] = id;
    const c = { id, x0: CW, x1: 0, y0: CH, y1: 0, n: 0 };
    while (sp) {
      const q = stack[--sp], x = q % CW, y = (q / CW) | 0;
      c.n++; if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      const nb = [x > 0 ? q - 1 : -1, x < CW - 1 ? q + 1 : -1, y > 0 ? q - CW : -1, y < CH - 1 ? q + CW : -1];
      for (const r of nb) if (r >= 0 && !label[r] && sdf[r] > 0) { label[r] = id; stack[sp++] = r; }
    }
    if (c.n > 120) comps.push(c);
  }
  return { sdf, tex, label, comps };
}
let curShape = 'kk';
function selectShape(key) {
  if (!shapeCache[key]) { const s = computeShape(SHAPES[key]); if (!s) return false; shapeCache[key] = s; }
  const s = shapeCache[key];
  SDF = s.sdf; LABEL = s.label; COMPS = s.comps; sdfTexData.set(s.tex);
  if (typeof sdfTex !== 'undefined') sdfTex.needsUpdate = true;
  curShape = key;
  if (cutterGroup) rebuildCutter();
  document.querySelectorAll('#shapes button').forEach(b => b.classList.toggle('active', b.dataset.shape === key));
  return true;
}
function sampleSDF(lx, ly) {
  const px = (lx / CUTW + 0.5) * CW - 0.5, py = (0.5 - ly / CUTH) * CH - 0.5;
  if (px < 0 || py < 0 || px >= CW - 1 || py >= CH - 1) return -1;
  const a = Math.floor(px), b = Math.floor(py), u = px - a, v = py - b, o = b * CW + a;
  return (SDF[o] * (1 - u) + SDF[o + 1] * u) * (1 - v) + (SDF[o + CW] * (1 - u) + SDF[o + CW + 1] * u) * v;
}

/* ---------- 6. 자르기: 조각 데이터 복사 → 반죽에 구멍 ---------- */
function cutStamp(cx, cy, rot) {
  compose();
  const out = [], c = Math.cos(rot), s = Math.sin(rot), PADP = 7;
  // (1) 덩어리별로 그 자리의 반죽 높이를 복사해 조각을 만든다 — 손자국도 그대로 따라감
  for (const comp of COMPS) {
    const bx0 = Math.max(0, comp.x0 - PADP), bx1 = Math.min(CW - 1, comp.x1 + PADP);
    const by0 = Math.max(0, comp.y0 - PADP), by1 = Math.min(CH - 1, comp.y1 + PADP);
    const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1, data = new Float32Array(bw * bh), data0 = new Float32Array(bw * bh);
    let filled = 0;
    for (let j = 0; j < bh; j++) {
      const crow = by1 - j, ly = (0.5 - (crow + 0.5) / CH) * CUTH;
      for (let i = 0; i < bw; i++) {
        const ci = bx0 + i, q = crow * CW + ci, lx = ((ci + 0.5) / CW - 0.5) * CUTW;
        const wx = cx + lx * c - ly * s, wy = cy + lx * s + ly * c;
        data0[j * bw + i] = sampleArr(P0, wx, wy);                          // 처음 모양 (음영 기준)
        if (LABEL[q] !== comp.id) continue;
        const sd = SDF[q], p = sampleArr(D, wx, wy);
        if (p < 0.12 * T) continue;
        const e = Math.min(1, sd / 0.032);
        data[j * bw + i] = p * Math.pow(Math.sin(e * Math.PI / 2), 0.62);    // 잘린 조각도 말랑하게 둥근 단면
        filled++;
      }
    }
    if (filled < comp.n * 0.12) continue;                                    // 반죽이 거의 없는 곳은 조각 없음
    const lcx = ((bx0 + bx1 + 1) / 2 / CW - 0.5) * CUTW, lcy = (0.5 - (by0 + by1 + 1) / 2 / CH) * CUTH;
    out.push({ data, data0, bw, bh, x: cx + lcx * c - lcy * s, y: cy + lcx * s + lcy * c, rot, lcx, lcy });
  }
  // (2) 원래 반죽에서 모양 부분을 지워 구멍을 낸다
  const rad = Math.hypot(CUTW, CUTH) / 2, [ci, cj] = w2t(cx, cy), ext = Math.ceil(rad / TEX);
  const i0 = Math.max(1, Math.floor(ci - ext)), i1 = Math.min(NX - 2, Math.ceil(ci + ext));
  const j0 = Math.max(1, Math.floor(cj - ext)), j1 = Math.min(NY - 2, Math.ceil(cj + ext));
  const ic = Math.cos(-rot), is = Math.sin(-rot), cutIn = -WALL * 0.6, edgeW = 0.028;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = j * NX + i; if (P[k] <= 0) continue;
    const x = (i + 0.5) * TEX - W / 2 - cx, y = (j + 0.5) * TEX - HH / 2 - cy;
    const sd = sampleSDF(x * ic - y * is, x * is + y * ic); if (sd < -0.036) continue;
    if (sd > cutIn) { P[k] = 0; E[k] = 0; V[k] = 0; continue; }
    if (sd > -edgeW) P[k] *= Math.pow(Math.sin(((-sd + cutIn) / (edgeW + cutIn)) * Math.PI / 2), 0.5);
    if (P[k] > 0.12 * T) P[k] += 0.05 * T * Math.exp(-(((sd + 0.026) / 0.012) ** 2));   // 눌려 밀린 테두리
    E[k] -= 0.08 * T * Math.exp(-(((sd + 0.012) / 0.01) ** 2));                          // 꾹 눌렸다 튀어오름
  }
  growE(i0, i1, j0, j1); markDirty(i0, i1, j0, j1);
  return out;
}

/* ---------- 7. Three.js ---------- */
const stage = document.getElementById('stage');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
  if (!renderer.capabilities.isWebGL2) throw new Error('WebGL2');
} catch (e) {
  const el = document.getElementById('err'); el.style.display = 'flex';
  el.textContent = '이 브라우저에서는 WebGL2를 사용할 수 없어 3D 반죽을 표시할 수 없어요. 최신 Chrome / Safari / Edge에서 열어주세요.';
  throw e;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0xffffff, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;   // 금속 커터(표준 재질)용. 반죽 셰이더는 색 변환을 직접 처리
renderer.autoClear = false;
stage.appendChild(renderer.domElement);
const hwLinear = renderer.extensions.has('OES_texture_float_linear');

const scene = new THREE.Scene(), pieceScene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
const group = new THREE.Group(), pieceGroup = new THREE.Group();
scene.add(group); pieceScene.add(pieceGroup);

function floatTex(data, w, h) {
  const t = new THREE.DataTexture(data, w, h, THREE.RedFormat, THREE.FloatType);
  t.minFilter = t.magFilter = hwLinear ? THREE.LinearFilter : THREE.NearestFilter;
  t.generateMipmaps = false; t.needsUpdate = true; return t;
}
const hTex = floatTex(D, NX, NY);
const sdfTex = new THREE.DataTexture(sdfTexData, CW, CH, THREE.RGBAFormat, THREE.UnsignedByteType);
sdfTex.minFilter = sdfTex.magFilter = THREE.LinearFilter; sdfTex.generateMipmaps = false;

// 반죽 사진 (표면 색) — 사진 그대로 반죽 위에 입힘
const photoTex = new THREE.TextureLoader().load(asset('dough-photo.jpg'));
photoTex.anisotropy = 8;
// 구운 쿠키 사진에서 추출한 설탕 입힌 듯한 오돌토돌한 결 (이음매 없는 512px 타일)
const bakeGrainTex = new THREE.TextureLoader().load(asset('baked-grain.jpg'));
bakeGrainTex.wrapS = bakeGrainTex.wrapT = THREE.RepeatWrapping; bakeGrainTex.anisotropy = 8;
const emptyPaint = new THREE.DataTexture(new Uint8Array(4), 1, 1); emptyPaint.needsUpdate = true;
const radialTex = new THREE.DataTexture(radialData, NA, 1, THREE.RGBAFormat, THREE.FloatType);
radialTex.wrapS = THREE.RepeatWrapping;
const OUTLINE_SRC = CFG.OUTLINE_IMAGE ? asset(CFG.OUTLINE_IMAGE) : null;   // 반죽 최초 외곽선 (흰색 = 반죽)
const MASK_SRC = asset('dough-mask.png');
const lightWorld = new THREE.Vector3(-0.5, 0.65, 0.9).normalize();
const lightLocal = lightWorld.clone();
const shadowDir = new THREE.Vector2(0.6, -0.8);

const common = /* glsl */`
  uniform sampler2D uH; uniform vec2 uTex; uniform vec2 uWorld; uniform float uT; uniform float uRise;
  float HsT(sampler2D tex, vec2 uv){
  #ifdef HWLIN
    return texture2D(tex, uv).r;
  #else
    vec2 st = uv*uTex - 0.5; vec2 i0 = floor(st); vec2 f = st - i0;
    ivec2 p = ivec2(i0); ivec2 mx = ivec2(uTex) - 1;
    float a = texelFetch(tex, clamp(p, ivec2(0), mx), 0).r;
    float b = texelFetch(tex, clamp(p+ivec2(1,0), ivec2(0), mx), 0).r;
    float c = texelFetch(tex, clamp(p+ivec2(0,1), ivec2(0), mx), 0).r;
    float d = texelFetch(tex, clamp(p+ivec2(1,1), ivec2(0), mx), 0).r;
    return mix(mix(a,b,f.x), mix(c,d,f.x), f.y);
  #endif
  }
  // 부드러운 3차(B-스플라인) 보간: 높이 지도의 칸 경계가 보이지 않게 함 (선형 보간 4번으로 계산)
  float Hs(vec2 uv){ return HsT(uH, uv); }
  float HsCT(sampler2D tex, vec2 uv){
    vec2 st = uv*uTex - 0.5; vec2 i = floor(st); vec2 f = st - i;
    vec2 f2 = f*f, f3 = f2*f;
    vec2 w0 = (1.0 - 3.0*f + 3.0*f2 - f3)/6.0, w1 = (4.0 - 6.0*f2 + 3.0*f3)/6.0;
    vec2 w2 = (1.0 + 3.0*f + 3.0*f2 - 3.0*f3)/6.0, w3 = f3/6.0;
    vec2 g0 = w0 + w1, g1 = w2 + w3;
    vec2 p0 = (i + 0.5 - 1.0 + w1/g0)/uTex, p1 = (i + 0.5 + 1.0 + w3/g1)/uTex;
    return g0.y*(g0.x*HsT(tex,vec2(p0.x,p0.y)) + g1.x*HsT(tex,vec2(p1.x,p0.y)))
         + g1.y*(g0.x*HsT(tex,vec2(p0.x,p1.y)) + g1.x*HsT(tex,vec2(p1.x,p1.y)));
  }
  float HsC(vec2 uv){ return HsCT(uH, uv); }
  float hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
  float vn(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),u.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x), u.y); }
  float fbm(vec2 p){ float s=0., a=.5; for(int i=0;i<4;i++){ s+=a*vn(p); p*=2.03; a*=.5; } return s; }
`;
const defines = hwLinear ? { HWLIN: '' } : {};

// 반죽/조각 공용 재질
// 핵심 아이디어: 색은 사진 그대로 쓰고, '처음 모양(H0)'과 '지금 모양(H)'의 빛 차이만 곱해준다.
// → 아무것도 안 했을 때는 사진과 똑같고, 누르거나 자른 곳에만 새 음영이 생긴다.
function makeDoughMat(tex, tex0, tw, th, ww, wh, ptex = emptyPaint) {
  return new THREE.ShaderMaterial({
    defines, transparent: true,
    uniforms: {
      uH: { value: tex }, uH0: { value: tex0 }, uTex: { value: new THREE.Vector2(tw, th) }, uWorld: { value: new THREE.Vector2(ww, wh) },
      uT: { value: T }, uRise: { value: 1 }, uBake: { value: 0 }, uOpacity: { value: 1 },
      uLight: { value: lightLocal.clone() }, uXf: { value: new THREE.Vector4(1, 0, 0, 0) },
      uOutLinear: { value: 0 }, uPhoto: { value: photoTex }, uPhotoRect: { value: new THREE.Vector4(0, 0, PW, PH) }, uRadial: { value: radialTex }, uBakeGrain: { value: bakeGrainTex }, uPaint: { value: ptex }
    },
    vertexShader: common + /* glsl */`
      varying vec2 vUv;
      void main(){ vUv = uv; vec3 p = position; p.z = Hs(uv)*uRise;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
    fragmentShader: common + /* glsl */`
      uniform float uBake; uniform float uOpacity; uniform vec3 uLight; uniform vec4 uXf;
      uniform float uOutLinear; uniform sampler2D uH0; uniform sampler2D uPhoto; uniform vec4 uPhotoRect; uniform sampler2D uRadial; uniform sampler2D uBakeGrain; uniform sampler2D uPaint; varying vec2 vUv;
      vec3 toLin(vec3 c){ return pow(c, vec3(2.2)); }
      vec2 toN(vec2 p){ return vec2(uXf.x*p.x - uXf.y*p.y, uXf.y*p.x + uXf.x*p.y) + uXf.zw; }
      const float GB = 0.55;   // 구운 결 타일 크기
      float det(vec2 p){ return uBake * 0.0006 * (texture2D(uBakeGrain, p/GB).r - 0.5); }
      vec2 gradOf(sampler2D t, vec2 uv, vec2 tx){
        float hl = HsCT(t, uv - vec2(tx.x,0.)), hr = HsCT(t, uv + vec2(tx.x,0.));
        float hd = HsCT(t, uv - vec2(0.,tx.y)), hu = HsCT(t, uv + vec2(0.,tx.y));
        return vec2((hr-hl)/(2.0*uWorld.x*tx.x), (hu-hd)/(2.0*uWorld.y*tx.y))*uRise;
      }
      float aoOf(sampler2D t, float H, vec2 uv){
        vec2 iw = 1.0/uWorld;
        float hb = HsT(t,uv+vec2(.017,0.)*iw) + HsT(t,uv-vec2(.017,0.)*iw) + HsT(t,uv+vec2(0.,.017)*iw) + HsT(t,uv-vec2(0.,.017)*iw)
                 + HsT(t,uv+vec2(.029,.029)*iw) + HsT(t,uv+vec2(-.029,.029)*iw) + HsT(t,uv+vec2(.029,-.029)*iw) + HsT(t,uv-vec2(.029,.029)*iw);
        return clamp(1.0 + 1.15*(H - hb*0.125)/uT, 0.5, 1.06);
      }
      float lightOf(vec3 N, vec3 L){ return 0.42*(0.7 + 0.3*N.z) + 0.68*clamp((dot(N, L) + 0.45)/1.45, 0.0, 1.0); }
      float specOf(vec3 N, vec3 L){ return pow(max(dot(N, normalize(L + vec3(0.,0.,1.))), 0.0), 26.0); }
      void main(){
        vec2 tx = 1.0/uTex;
        float H = HsC(vUv);
        float fw = fwidth(H) + 1e-5;
        float alpha = smoothstep(0.0012 - fw, 0.0012 + fw, H) * uOpacity;
        if (alpha < 0.01) discard;
        vec2 p = (vUv-0.5)*uWorld, pn = toN(p);
        vec3 L = normalize(uLight);

        vec2 grad = gradOf(uH, vUv, tx);
        float e = 0.0009, d0 = det(pn);
        grad += vec2(det(toN(p+vec2(e,0.)))-d0, det(toN(p+vec2(0.,e)))-d0)/e;
        vec3 N = normalize(vec3(-grad, 1.0));
        float H0 = HsCT(uH0, vUv);
        vec3 N0 = normalize(vec3(-gradOf(uH0, vUv, tx), 1.0));

        // 처음 대비 달라진 만큼만 음영 (누른 자국, 잘린 단면, 늘어난 곳)
        float ratio = clamp(lightOf(N, L)/lightOf(N0, L), 0.4, 1.3) * clamp(aoOf(uH, H, vUv)/aoOf(uH0, H0, vUv), 0.5, 1.15);
        ratio = ratio > 1.0 ? mix(1.0, ratio, 0.6) : ratio;   // 원래 어두운 곳이 펴질 때 과하게 밝아지지 않게
        float spec = (specOf(N, L) - specOf(N0, L)) * 0.07 * (1.0 - 0.6*uBake) + uBake * 0.045 * specOf(N, L);   // 구우면 은은한 버터 광택

        // 새 외곽선 → 사진 속 원래 외곽선으로 늘려 맞춤 (사진의 말린 테두리가 새 테두리를 따라감)
        float ang = atan(pn.y, pn.x);
        float fa = (ang + 3.14159265)/6.2831853*${NA}.0 - 0.5;
        float a0 = floor(fa); float af = fa - a0;
        vec2 ra = texelFetch(uRadial, ivec2(int(mod(a0, ${NA}.0)), 0), 0).rg;
        vec2 rb = texelFetch(uRadial, ivec2(int(mod(a0 + 1.0, ${NA}.0)), 0), 0).rg;
        vec2 rr = mix(ra, rb, af);
        vec2 pPhoto = pn * (rr.x / max(rr.y, 1e-3));
        vec3 ph = texture2D(uPhoto, (pPhoto - uPhotoRect.xy)/uPhotoRect.zw + 0.5).rgb;
        // 늘어나거나 밀려난 반죽은 사진 테두리의 그늘색이 아니라, 같은 방향 테두리 안쪽의 밝은 반죽색을 씀
        float rp = length(pPhoto);
        vec2 pIn = pPhoto * min(1.0, max(rr.x - 0.075, 0.05) / max(rp, 1e-3));
        vec3 phIn = texture2D(uPhoto, (pIn - uPhotoRect.xy)/uPhotoRect.zw + 0.5).rgb;
        float outside = smoothstep(-0.004, 0.02, length(pn) - rr.y);
        float pushed = smoothstep(0.15*uT, 0.5*uT, H - HsCT(uH0, vUv)) * smoothstep(-0.09, -0.02, rp - rr.x);
        ph = mix(ph, phIn, max(outside, pushed * 0.8));
        // 굽기: 사진의 밝고 어두운 결은 유지한 채 색만 노릇하게
        float thin = 1.0 - smoothstep(0.25*uT, 0.85*uT, H);
        float hi = clamp((H/uT - 1.0)*2.0, 0.0, 1.0);
        // 구운 쿠키 사진에서 측정한 색: 가운데 밝은 황금색 → 가장자리 진한 주황빛 황금색
        float b = uBake * (0.66 + 0.48*thin + 0.08*(vn(pn*5.0)-0.5) - 0.04*hi);
        vec3 c0 = vec3(0.873,0.78,0.644), c1 = vec3(0.955,0.80,0.50), c2 = vec3(0.962,0.736,0.295), c3 = vec3(0.86,0.52,0.12), c4 = vec3(0.77,0.44,0.13);
        vec3 ramp = b < 0.33 ? mix(c0,c1,b/0.33) : b < 0.66 ? mix(c1,c2,(b-0.33)/0.33) : b < 1.0 ? mix(c2,c3,(b-0.66)/0.34) : mix(c3,c4,clamp((b-1.0)/0.4,0.,1.));
        float lum = dot(ph, vec3(0.299,0.587,0.114)) / 0.7925;
        float gB = texture2D(uBakeGrain, pn/GB).r;
        vec3 baked = ramp * mix(1.0, lum, 0.3) * (1.0 + (gB - 0.5)*0.24);   // 반죽 주름은 옅게, 설탕 알갱이 반짝임
        vec3 base = mix(ph, baked, smoothstep(0.0, 0.35, uBake));

        vec3 col = toLin(base) * ratio + max(spec, -0.03);
        // 초코펜 층: 굽기 이후에 그린 색 (도톰하게 올라온 높이 덕분에 음영도 생김), 살짝 윤기
        vec4 pt = texture2D(uPaint, vUv);
        if (pt.a > 0.003) {
          vec3 ic = toLin(pt.rgb) * clamp(ratio, 0.5, 1.45) + vec3(1.0, 0.97, 0.94) * specOf(N, L) * 0.35;
          col = mix(col, ic, pt.a);
        }
        gl_FragColor = vec4(uOutLinear > 0.5 ? max(col, 0.0) : pow(max(col, 0.0), vec3(1.0/2.2)), alpha);   // 스냅샷(sRGB 타깃)일 땐 선형으로
      }`
  });
}
// 그림자 재질: 높이 지도를 흐리게 샘플해 부드러운 그림자를 만든다
function makeShadowMat(tex, tw, th, ww, wh, pw, ph) {
  return new THREE.ShaderMaterial({
    defines, transparent: true, depthWrite: false, depthTest: false,
    uniforms: {
      uH: { value: tex }, uTex: { value: new THREE.Vector2(tw, th) }, uWorld: { value: new THREE.Vector2(ww, wh) },
      uT: { value: T }, uRise: { value: 1 }, uPlane: { value: new THREE.Vector2(pw, ph) },
      uOff: { value: new THREE.Vector2(0.024, -0.032) }, uCOff: { value: new THREE.Vector2(0.006, -0.008) },
      uRad: { value: 0.09 }, uA: { value: 0.15 }, uC: { value: 0.12 }, uOpacity: { value: 1 }
    },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader: common + /* glsl */`
      uniform vec2 uPlane, uOff, uCOff; uniform float uRad, uA, uC, uOpacity; varying vec2 vUv;
      float cov(vec2 o){ vec2 uv = ((vUv-0.5)*uPlane - o)/uWorld + 0.5;
        if (uv.x<0.||uv.y<0.||uv.x>1.||uv.y>1.) return 0.; return smoothstep(0.0005, 0.004, Hs(uv)); }
      void main(){
        float s = 0.;
        for (int i=0;i<10;i++){ float a = float(i)*2.39996; float r = sqrt((float(i)+0.5)/10.0)*uRad; s += cov(uOff + vec2(cos(a),sin(a))*r); }
        s *= 0.1;
        float c = 0.;
        if (uC > 0.001) { for (int i=0;i<4;i++){ float a = float(i)*1.5708+0.6; c += cov(uCOff + vec2(cos(a),sin(a))*0.008); } c *= 0.25; }
        float a = (uA*s + uC*c) * uOpacity * uRise;
        if (a < 0.002) discard;
        gl_FragColor = vec4(0.36,0.29,0.22, a);
      }`
  });
}

const h0Tex = floatTex(P0, NX, NY);
const doughMat = makeDoughMat(hTex, h0Tex, NX, NY, W, HH);
const shadowMat = makeShadowMat(hTex, NX, NY, W, HH, W, HH);
const shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(W, HH), shadowMat);
shadowMesh.position.z = -0.001; shadowMesh.renderOrder = 0; group.add(shadowMesh);
const doughMesh = new THREE.Mesh(new THREE.PlaneGeometry(W, HH, NX / 2, NY / 2), doughMat);
doughMesh.renderOrder = 1; group.add(doughMesh);

/* 커터 (위에서 본 금속 테두리) + 커터 그림자 */
const cutterCommon = /* glsl */`
  uniform sampler2D uSdf; uniform vec2 uSize; uniform float uRange;
  float S(vec2 uv){ if (uv.x<0.||uv.y<0.||uv.x>1.||uv.y>1.) return -uRange; return (texture2D(uSdf, uv).r - 0.5)*2.0*uRange; }
`;
const cutterShadowMat = new THREE.ShaderMaterial({
  transparent: true, depthTest: false, depthWrite: false,
  uniforms: { uSdf: { value: sdfTex }, uSize: { value: new THREE.Vector2(CUTW, CUTH) }, uRange: { value: SDF_RANGE }, uOff: { value: new THREE.Vector2() }, uBlur: { value: 0.01 }, uAlpha: { value: 0.2 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: cutterCommon + /* glsl */`
    uniform vec2 uOff; uniform float uBlur; uniform float uAlpha; varying vec2 vUv;
    void main(){
      float d = abs(S(vUv - uOff/uSize)) - ${WALL.toFixed(4)};
      gl_FragColor = vec4(0.22, 0.15, 0.08, (1.0 - smoothstep(-uBlur, uBlur*1.6, d))*uAlpha);
    }`
});
const cutterShadow = new THREE.Mesh(new THREE.PlaneGeometry(CUTW, CUTH), cutterShadowMat);
/* 3D 스테인리스 쿠키 커터: 모양의 윤곽선을 따라 얇고 높은 금속 벽 + 둥글게 말린 윗테두리 */
const pmrem = new THREE.PMREMGenerator(renderer);
pieceScene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;   // 금속에 비치는 주변 환경
const sun = new THREE.DirectionalLight(0xffffff, 1.05); sun.position.copy(lightWorld).multiplyScalar(5); pieceScene.add(sun);
function brushedTexture() {          // 벽 둘레 방향으로 난 헤어라인(브러시) 결
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 256;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(512, 256);
  for (let y = 0; y < 256; y++) {
    const row = 0.82 + 0.12 * Math.random() + 0.06 * Math.sin(y * 0.7);
    for (let x = 0; x < 512; x++) {
      const v = Math.max(0, Math.min(1, row + (Math.random() - 0.5) * 0.05)) * 255, o = (y * 512 + x) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = v; img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
const brushed = brushedTexture();
const steelMat = new THREE.MeshStandardMaterial({ color: STEEL.color, metalness: 1.0, roughness: STEEL.roughness, map: brushed, roughnessMap: brushed, envMapIntensity: STEEL.reflection });
// 윤곽선 추출 (marching squares): SDF가 0인 선을 따라 닫힌 고리들을 찾는다
function contourLoops() {
  const w = CW, h = CH, pts = new Map(), adj = new Map(), val = (i, j) => SDF[j * w + i];
  const ep = (i, j, dir) => {
    const id = (j * w + i) * 2 + dir;
    if (!pts.has(id)) { const a = val(i, j), b = dir ? val(i, j + 1) : val(i + 1, j), t = a / (a - b); pts.set(id, dir ? [i, j + t] : [i + t, j]); }
    return id;
  };
  const link = (a, b) => { if (!adj.has(a)) adj.set(a, []); if (!adj.has(b)) adj.set(b, []); adj.get(a).push(b); adj.get(b).push(a); };
  for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) {
    const c = (val(i, j) > 0) | (val(i + 1, j) > 0) << 1 | (val(i + 1, j + 1) > 0) << 2 | (val(i, j + 1) > 0) << 3;
    if (c === 0 || c === 15) continue;
    const T_ = () => ep(i, j, 0), Rr = () => ep(i + 1, j, 1), B = () => ep(i, j + 1, 0), Lf = () => ep(i, j, 1);
    const ctr = (val(i, j) + val(i + 1, j) + val(i + 1, j + 1) + val(i, j + 1)) > 0;
    switch (c) {
      case 1: case 14: link(Lf(), T_()); break;
      case 2: case 13: link(T_(), Rr()); break;
      case 3: case 12: link(Lf(), Rr()); break;
      case 4: case 11: link(Rr(), B()); break;
      case 6: case 9: link(T_(), B()); break;
      case 7: case 8: link(Lf(), B()); break;
      case 5: if (ctr) { link(T_(), Rr()); link(B(), Lf()); } else { link(Lf(), T_()); link(Rr(), B()); } break;
      case 10: if (ctr) { link(Lf(), T_()); link(Rr(), B()); } else { link(T_(), Rr()); link(B(), Lf()); } break;
    }
  }
  const seen = new Set(), loops = [];
  for (const start of adj.keys()) {
    if (seen.has(start)) continue;
    const loop = []; let prev = -1, cur = start;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur); loop.push(pts.get(cur));
      const nb = adj.get(cur); const nx = nb.find(n => n !== prev && !seen.has(n)); prev = cur; cur = nx;
    }
    if (loop.length > 12) loops.push(loop.map(([px, py]) => [((px + 0.5) / CW - 0.5) * CUTW, (0.5 - (py + 0.5) / CH) * CUTH]));
  }
  return loops;
}
function resampleLoop(loop, ds) {
  const n = loop.length, cum = [0];
  for (let i = 0; i < n; i++) { const p = loop[i], q = loop[(i + 1) % n]; cum.push(cum[i] + Math.hypot(q[0] - p[0], q[1] - p[1])); }
  const total = cum[n], m = Math.max(8, Math.round(total / ds)), out = [];
  let seg = 0;
  for (let k = 0; k < m; k++) {
    const s = k * total / m;
    while (cum[seg + 1] < s) seg++;
    const p = loop[seg], q = loop[(seg + 1) % n], t = (s - cum[seg]) / ((cum[seg + 1] - cum[seg]) || 1);
    out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
  }
  for (let it = 0; it < 2; it++) {          // 픽셀 계단을 살짝 다듬기
    const c = out.map(p => p.slice());
    for (let i = 0; i < out.length; i++) { const p = c[(i - 1 + out.length) % out.length], q = c[(i + 1) % out.length];
      out[i] = [(p[0] + 2 * c[i][0] + q[0]) / 4, (p[1] + 2 * c[i][1] + q[1]) / 4]; }
  }
  return out;
}
function buildCutterGeometry() {
  // 단면: 바깥벽 → 둥글게 말린 윗테두리 → 안쪽벽
  const r = CUT_T * 1.45, prof = [[CUT_T, 0, 1, 0], [CUT_T, CUT_H, 1, 0]];
  for (let k = 0; k <= 8; k++) { const a = (k / 8) * Math.PI; prof.push([Math.cos(a) * r, CUT_H + Math.sin(a) * r, Math.cos(a), Math.sin(a)]); }
  prof.push([-CUT_T, CUT_H, -1, 0], [-CUT_T, 0, -1, 0]);
  const pos = [], nor = [], uv = [], idx = [], nk = prof.length;
  for (const raw of contourLoops()) {
    const loop = resampleLoop(raw, 0.0028), n = loop.length; if (n < 8) continue;
    const base = pos.length / 3; let s = 0;
    for (let i = 0; i < n; i++) {
      const p = loop[i], a = loop[(i - 1 + n) % n], b = loop[(i + 1) % n];
      let tx = b[0] - a[0], ty = b[1] - a[1]; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      let nx = ty, ny = -tx;
      if (sampleSDF(p[0] + nx * 0.003, p[1] + ny * 0.003) > sampleSDF(p[0] - nx * 0.003, p[1] - ny * 0.003)) { nx = -nx; ny = -ny; }  // 바깥쪽 향하게
      if (i) s += Math.hypot(p[0] - loop[i - 1][0], p[1] - loop[i - 1][1]);
      prof.forEach(([o, z, pn, pz], k) => {
        pos.push(p[0] + nx * o, p[1] + ny * o, z); nor.push(nx * pn, ny * pn, pz); uv.push(s / 0.12, k / (nk - 1) + z * 4);
      });
    }
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n;
      for (let k = 0; k < nk - 1; k++) {
        const A = base + i * nk + k, Bv = base + i2 * nk + k, C = base + i2 * nk + k + 1, Dv = base + i * nk + k + 1;
        idx.push(A, Bv, C, A, C, Dv);
      }
    }
    // 앞면 방향 맞추기 (바깥벽 첫 사각형의 면 방향이 법선과 반대면 이 고리 전체 뒤집기)
    const v = k => new THREE.Vector3(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]);
    const A = base, Bv = base + nk, C = base + nk + 1;
    const fn = v(Bv).sub(v(A)).cross(v(C).sub(v(A)));
    if (fn.dot(new THREE.Vector3(nor[A * 3], nor[A * 3 + 1], nor[A * 3 + 2])) < 0) {
      const startIdx = idx.length - n * (nk - 1) * 6;
      for (let q = startIdx; q < idx.length; q += 3) { const t = idx[q + 1]; idx[q + 1] = idx[q + 2]; idx[q + 2] = t; }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
cutterGroup = new THREE.Group();
const cutterMesh = new THREE.Mesh(new THREE.BufferGeometry(), steelMat);
cutterMesh.renderOrder = 901; cutterGroup.add(cutterMesh);
function rebuildCutter() { cutterMesh.geometry.dispose(); cutterMesh.geometry = buildCutterGeometry(); }
cutterShadow.renderOrder = 900;
cutterGroup.visible = cutterShadow.visible = false;
pieceGroup.add(cutterShadow, cutterGroup);

/* ---------- 8. 잘린 조각 ---------- */
const pieces = [];
let pieceSerial = 0, stampSerial = 0;
function createPiece(src) {
  const pw = src.bw * CPX, ph = src.bh * CPX;
  const tex = floatTex(src.data, src.bw, src.bh), tex0 = floatTex(src.data0, src.bw, src.bh);
  const paint = new Uint8Array(src.bw * src.bh * 4);
  const paintTex = new THREE.DataTexture(paint, src.bw, src.bh); paintTex.minFilter = paintTex.magFilter = THREE.LinearFilter; paintTex.needsUpdate = true;
  const mat = makeDoughMat(tex, tex0, src.bw, src.bh, pw, ph, paintTex);
  mat.uniforms.uXf.value.set(Math.cos(src.rot), Math.sin(src.rot), src.x, src.y);   // 반죽과 같은 결/덧가루 무늬 유지
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph, Math.ceil(src.bw / 2), Math.ceil(src.bh / 2)), mat);
  mesh.renderOrder = 10 + (pieceSerial++);
  const spw = pw + 0.4, sph = ph + 0.4;
  const smat = makeShadowMat(tex, src.bw, src.bh, pw, ph, spw, sph);
  const smesh = new THREE.Mesh(new THREE.PlaneGeometry(spw, sph), smat);
  smesh.renderOrder = 2;
  pieceGroup.add(mesh); group.add(smesh);
  const pc = {
    mesh, mat, smesh, smat, tex, tex0, paint, paintTex, data: src.data, bw: src.bw, bh: src.bh, base: null, ih: null, r: Math.hypot(pw, ph) / 2, pw, ph, lcx: src.lcx, lcy: src.lcy, sid: 0,
    x: src.x, y: src.y, z: 0, rz: src.rot, tiltX: 0, tiltY: 0, sxy: 1, sz: 1, S: 1, surf: 0, lift: 0, op: 1,
    state: 'wait', t: 0, delay: 0
  };
  pieces.push(pc); applyPiece(pc);
  return pc;
}
function disposePiece(pc) {
  pieceGroup.remove(pc.mesh); group.remove(pc.smesh);
  pc.mesh.geometry.dispose(); pc.smesh.geometry.dispose(); pc.mat.dispose(); pc.smat.dispose(); pc.tex.dispose(); pc.tex0.dispose(); pc.paintTex.dispose();
}
// 튀어나와 착지할 자리 고르기 (다른 조각·자기 구멍과 덜 겹치고 화면 안쪽)
function chooseLanding(pc, cx, cy, stampR) {
  let best = null, bestScore = 1e9;
  for (let a = 0; a < 12; a++) for (const extra of [0, 0.1, 0.22]) {
    const ang = a / 12 * Math.PI * 2 + rand() * 0.3, d = 0.16 + pc.r * 1.05 + extra;
    const ex = pc.x + Math.cos(ang) * d, ey = pc.y + Math.sin(ang) * d;
    let sc = rand() * 0.15 + extra * 0.4;
    for (const q of pieces) {
      if (q === pc || q.state === 'vanish') continue;
      const qx = q.ex ?? q.x, qy = q.ey ?? q.y;
      sc += Math.max(0, (pc.r + q.r) * 0.85 - Math.hypot(ex - qx, ey - qy)) * 8;
    }
    sc += Math.max(0, stampR * 0.75 + pc.r * 0.5 - Math.hypot(ex - cx, ey - cy)) * 6;
    sc += (Math.max(0, Math.abs(ex) - 1.25) + Math.max(0, Math.abs(ey) - 0.75)) * 20;
    if (sampleD(ex, ey) < 0.3 * T) sc += 0.25;
    if (sc < bestScore) { bestScore = sc; best = [ex, ey]; }
  }
  return best;
}
function landingZ(pc, ex, ey) {
  const d = baked ? 0 : sampleD(ex, ey);              // 구운 뒤에는 반죽이 치워져 있으니 바닥(팬) 위
  let z = d > 0.3 * T ? d + 0.002 : 0.002;
  for (const q of pieces) {
    if (q === pc || q.state === 'vanish' || q.ez === undefined) continue;
    if (Math.hypot(ex - q.ex, ey - q.ey) < (pc.r + q.r) * 0.6) z = Math.max(z, q.ez + T * 1.05);
  }
  return z;
}
function launchPieces(list, cx, cy) {
  const stampR = Math.hypot(CUTW, CUTH) / 2 * 0.55;
  list.forEach((pc, n) => {
    const [ex, ey] = chooseLanding(pc, cx, cy, stampR);
    pc.ex = ex; pc.ey = ey; pc.ez = landingZ(pc, ex, ey); pc.ezSurf = pc.ez - 0.002;
    pc.sx0 = pc.x; pc.sy0 = pc.y; pc.rz0 = pc.rz; pc.rz1 = pc.rz + (rand() - 0.5) * 0.9;
    const dl = Math.hypot(ex - pc.x, ey - pc.y) || 1; pc.dirx = (ex - pc.x) / dl; pc.diry = (ey - pc.y) / dl;
    pc.state = 'wait'; pc.t = 0; pc.delay = 0.26 + n * 0.06;
  });
}
const _v2 = new THREE.Vector2(), _l = new THREE.Vector3(), zAxis = new THREE.Vector3(0, 0, 1);
function applyPiece(pc) {
  pc.mesh.position.set(pc.x, pc.y, pc.z);
  pc.mesh.rotation.set(pc.tiltX, pc.tiltY, pc.rz);
  pc.mesh.scale.set(pc.sxy * pc.S, pc.sxy * pc.S, pc.sz * pc.S);
  pc.mat.uniforms.uLight.value.copy(_l.copy(lightLocal).applyAxisAngle(zAxis, -pc.rz));
  pc.mat.uniforms.uOpacity.value = pc.op;
  // 그림자: 높이 뜰수록 멀리·흐리게·옅게
  pc.smesh.position.set(pc.x, pc.y, pc.surf + 0.001);
  pc.smesh.rotation.z = pc.rz; pc.smesh.scale.setScalar(pc.S);
  const L = pc.lift, u = pc.smat.uniforms;
  const [ox, oy] = rot2(shadowDir.x * (0.02 + L * 0.8), shadowDir.y * (0.02 + L * 0.8), -pc.rz);
  const [cx, cy] = rot2(shadowDir.x * 0.006, shadowDir.y * 0.006, -pc.rz);
  u.uOff.value.set(ox / pc.S, oy / pc.S); u.uCOff.value.set(cx, cy);
  u.uRad.value = 0.025 + L * 0.16;
  u.uA.value = pc.state === 'wait' ? 0 : 0.30 / (1 + L * 8);
  u.uC.value = pc.state === 'wait' ? 0 : 0.12 * Math.max(0, 1 - L * 40);
  u.uOpacity.value = pc.op;
}
function updatePieces(dt) {
  for (let n = pieces.length - 1; n >= 0; n--) {
    const pc = pieces[n]; pc.t += dt;
    if (pc.state === 'wait') {
      if (pc.t >= pc.delay) { pc.state = 'fly'; pc.t = 0; }
    } else if (pc.state === 'fly') {                         // 톡! 튀어 올라 포물선으로 날아감
      const u = Math.min(1, pc.t / 0.62), uh = 1 - Math.pow(1 - u, 1.7);
      pc.x = pc.sx0 + (pc.ex - pc.sx0) * uh; pc.y = pc.sy0 + (pc.ey - pc.sy0) * uh;
      pc.z = pc.ez * u + 0.3 * 4 * u * (1 - u);
      pc.rz = pc.rz0 + (pc.rz1 - pc.rz0) * uh;
      const amt = Math.sin(Math.PI * u) * 0.5; pc.tiltX = -pc.diry * amt; pc.tiltY = pc.dirx * amt;
      const pop = Math.sin(Math.min(1, u / 0.3) * Math.PI); pc.sz = 1 + 0.18 * pop; pc.sxy = 1 + 0.03 * pop;
      pc.surf = pc.ezSurf * uh; pc.lift = Math.max(0, pc.z - pc.surf);
      if (u >= 1) { pc.state = 'bounce'; pc.t = 0; }
    } else if (pc.state === 'drag') {                        // 집혀서 커서를 따라다님: 살짝 떠오르고 움직이는 방향으로 기울어짐
      const k = 1 - Math.exp(-dt * 16), px = pc.x, py = pc.y;
      pc.x += (drag.tx + drag.ox - pc.x) * k; pc.y += (drag.ty + drag.oy - pc.y) * k;
      const vx = (pc.x - px) / Math.max(dt, 1e-3), vy = (pc.y - py) / Math.max(dt, 1e-3);
      pc.vx = (pc.vx || 0) * 0.7 + vx * 0.3; pc.vy = (pc.vy || 0) * 0.7 + vy * 0.3;
      pc.surf = baked ? 0 : Math.max(0, sampleD(pc.x, pc.y));
      pc.z += (pc.surf + 0.13 - pc.z) * (1 - Math.exp(-dt * 12));
      const tx = Math.max(-0.4, Math.min(0.4, -pc.vy * 0.22)), ty = Math.max(-0.4, Math.min(0.4, pc.vx * 0.22));
      pc.tiltX += (tx - pc.tiltX) * (1 - Math.exp(-dt * 10)); pc.tiltY += (ty - pc.tiltY) * (1 - Math.exp(-dt * 10));
      pc.sz = pc.sxy = 1; pc.lift = pc.z - pc.surf;
    } else if (pc.state === 'drop') {                        // 놓으면 톡 떨어짐 → 통통 튀기(bounce)
      const u = Math.min(1, pc.t / 0.2);
      pc.z = pc.dz0 + (pc.ez - pc.dz0) * u * u;
      pc.tiltX *= 1 - u * 0.5; pc.tiltY *= 1 - u * 0.5; pc.lift = pc.z - pc.surf;
      if (u >= 1) { pc.state = 'bounce'; pc.t = 0; pc.surf = pc.ez - 0.002; }
    } else if (pc.state === 'bounce') {                      // 착지: 통통 튀고 말랑하게 찌그러졌다 복원
      const u = Math.min(1, pc.t / 0.7);
      pc.z = pc.ez + 0.06 * Math.abs(Math.sin(u * Math.PI * 2.2)) * Math.exp(-u * 4.5);
      const sq = Math.exp(-u * 7) * Math.cos(u * 26); pc.sz = 1 - 0.2 * sq; pc.sxy = 1 + 0.07 * sq;
      const wob = 0.07 * Math.exp(-u * 6) * Math.sin(u * 24); pc.tiltX = -pc.diry * wob; pc.tiltY = pc.dirx * wob;
      pc.lift = pc.z - pc.surf;
      if (u >= 1) { pc.state = baked ? 'tray' : 'rest'; pc.z = pc.ez; pc.sz = pc.sxy = 1; pc.tiltX = pc.tiltY = 0; pc.lift = 0.002; }
    } else if (pc.state === 'gather') {                      // 굽기 전: 가운데로 모여 정렬
      const u = Math.min(1, pc.t / 1.0), e = ease(u);
      pc.x = pc.g0.x + (pc.gx - pc.g0.x) * e; pc.y = pc.g0.y + (pc.gy - pc.g0.y) * e;
      pc.z = pc.g0.z + (pc.gz - pc.g0.z) * e + 0.12 * 4 * u * (1 - u);
      pc.rz = pc.g0.rz + (pc.grz - pc.g0.rz) * e; pc.S = pc.g0.S + (pc.gS - pc.g0.S) * e;
      pc.surf = pc.g0.surf * (1 - e); pc.lift = Math.max(0.002, pc.z - pc.surf);
      pc.tiltX = pc.g0.tx * (1 - e); pc.tiltY = pc.g0.ty * (1 - e); pc.sz = pc.sxy = 1;
      if (u >= 1) { pc.state = 'tray'; pc.lift = 0.002; }
    } else if (pc.state === 'vanish') {
      const u = Math.min(1, pc.t / 0.35); pc.op = 1 - u; pc.S = pc.vS * (1 - 0.15 * u);
      if (u >= 1) { disposePiece(pc); pieces.splice(n, 1); continue; }
    }
    applyPiece(pc);
  }
}
const livePieces = () => pieces.filter(p => p.state !== 'vanish');
// 집어 옮기기
const drag = { pc: null, tx: 0, ty: 0, ox: 0, oy: 0 };
const GRAB_STATES = ['rest', 'tray'];
const canGrab = () => !baking && !finished && !picking && resetT < 0 && (baked ? mode === 'hand' : (mode === 'touch' || (mode === 'stamp' && stamp.phase === 'hover')));
function grabPiece(p, e) {
  const hit = pieceAt(p.x, p.y, GRAB_STATES); if (!hit) return false;
  const pc = hit.pc;
  drag.pc = pc; drag.carry = false; drag.downX = e.clientX; drag.downY = e.clientY; drag.downT = performance.now(); drag.tx = p.x; drag.ty = p.y; drag.ox = pc.x - p.x; drag.oy = pc.y - p.y;
  pc.state = 'drag'; pc.t = 0; pc.vx = pc.vy = 0;
  pc.mesh.renderOrder = 10 + (pieceSerial++);                 // 집은 조각을 맨 위로
  return true;
}
function dropPiece() {
  const pc = drag.pc; if (!pc) return; drag.pc = null;
  pc.x = Math.max(-1.6, Math.min(1.6, pc.x)); pc.y = Math.max(-0.95, Math.min(0.95, pc.y));
  pc.ex = pc.x; pc.ey = pc.y; pc.ez = landingZ(pc, pc.x, pc.y);
  const v = Math.hypot(pc.vx, pc.vy) || 1; pc.dirx = pc.vx / v; pc.diry = pc.vy / v;
  pc.dz0 = pc.z; pc.state = 'drop'; pc.t = 0;
}

/* ---------- 8-1. 꾸미기 (굽기 이후에만): 초코펜 + 토핑 뿌리기 ---------- */
let trayS = 1, penColor = [0x4a, 0x2a, 0x1a], topType = 'rainbow';
const hexRGB = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
// 화면 위치 → 그 아래에 있는 구운 쿠키와 그 안의 칸 좌표
function pieceAt(x, y, states = ['tray']) {
  for (let n = pieces.length - 1; n >= 0; n--) {
    const pc = pieces[n]; if (!states.includes(pc.state)) continue;
    const [qx, qy] = rot2(x - pc.x, y - pc.y, -pc.rz), u = qx / pc.S / pc.pw + 0.5, v = qy / pc.S / pc.ph + 0.5;
    if (u <= 0 || v <= 0 || u >= 1 || v >= 1) continue;
    const fi = u * pc.bw - 0.5, fj = v * pc.bh - 0.5, src = pc.base || pc.data;
    const a = Math.max(0, Math.min(pc.bw - 2, Math.floor(fi))), b = Math.max(0, Math.min(pc.bh - 2, Math.floor(fj))), uu = fi - a, vv = fj - b, o = b * pc.bw + a;
    const h0 = (src[o] * (1 - uu) + src[o + 1] * uu) * (1 - vv) + (src[o + pc.bw] * (1 - uu) + src[o + pc.bw + 1] * uu) * vv;
    if (h0 < 0.15 * T) continue;
    const d = pc.data, h = (d[o] * (1 - uu) + d[o + 1] * uu) * (1 - vv) + (d[o + pc.bw] * (1 - uu) + d[o + pc.bw + 1] * uu) * vv;
    return { pc, fi, fj, h };
  }
  return null;
}
const dirtyPieces = new Set();
function penDot(x, y) {           // 쿠키 위에만 둥글고 도톰한 초코펜 자국
  const hit = pieceAt(x, y); if (!hit) return;
  const pc = hit.pc; if (!pc.base) { pc.base = pc.data.slice(); pc.ih = new Float32Array(pc.data.length); }
  const Rt = PEN_R / (CPX * pc.S), ext = Math.ceil(Rt * 1.2 + 1);
  for (let j = Math.max(0, Math.floor(hit.fj - ext)); j <= Math.min(pc.bh - 1, Math.ceil(hit.fj + ext)); j++)
    for (let i = Math.max(0, Math.floor(hit.fi - ext)); i <= Math.min(pc.bw - 1, Math.ceil(hit.fi + ext)); i++) {
      const k = j * pc.bw + i; if (pc.base[k] < 0.15 * T) continue;
      const d = Math.hypot(i - hit.fi, j - hit.fj) / Rt; if (d > 1.15) continue;
      const cov = smooth(1.15, 0.8, d) * 255, o = k * 4;
      if (cov >= pc.paint[o + 3]) { pc.paint[o] = penColor[0]; pc.paint[o + 1] = penColor[1]; pc.paint[o + 2] = penColor[2]; pc.paint[o + 3] = cov; }
      pc.ih[k] = Math.max(pc.ih[k], ICING_H * Math.sqrt(Math.max(0, 1 - d * d)));
      pc.data[k] = pc.base[k] + pc.ih[k];
    }
  dirtyPieces.add(pc);
}
function penLine(a, b) {
  const L = Math.hypot(b.x - a.x, b.y - a.y), n = Math.max(1, Math.ceil(L / (PEN_R * 0.3)));
  for (let s = 1; s <= n; s++) penDot(a.x + (b.x - a.x) * s / n, a.y + (b.y - a.y) * s / n);
}
// 토핑 (위에서 떨어져 통통 튀다가 쿠키 위에 앉음)
const TOPS = {
  rainbow: { geo: new THREE.CapsuleGeometry(0.0042, 0.013, 4, 8).rotateZ(Math.PI / 2), off: 0.0034, rough: 0.42,
    colors: ['#f48fb1', '#ffd54f', '#81d4fa', '#a5d6a7', '#ffb74d', '#ffffff', '#ce93d8'] },
  choco: { geo: new THREE.ConeGeometry(0.0085, 0.009, 12).rotateX(Math.PI / 2).translate(0, 0, 0.0045), off: -0.0008, rough: 0.5,
    colors: ['#4a2a18', '#3c2213', '#5b3521'] },
};
const MAX_TOPS = 3000, sprinkles = [], topMesh = {};
for (const [k, t] of Object.entries(TOPS)) {
  const m = new THREE.InstancedMesh(t.geo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: t.rough, metalness: 0 }), MAX_TOPS);
  m.count = 0; m.frustumCulled = false; m.renderOrder = 950; topMesh[k] = m; pieceGroup.add(m);
}
const spray = { on: false, x: 0, y: 0, acc: 0 };
function spawnTops(cx, cy, n) {
  for (let i = 0; i < n; i++) {
    if (sprinkles.length >= MAX_TOPS * 3) return;
    const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * SPRAY_R * trayS, x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    const hit = pieceAt(x, y), t = TOPS[topType];
    const ground = hit ? hit.pc.z + hit.h * hit.pc.mat.uniforms.uRise.value * hit.pc.S : 0.001;
    sprinkles.push({ type: topType, x, y, ground, stray: !hit, hitPc: hit ? hit.pc : null, owner: null, sc: 1, life: 0.5, z: ground + 0.18 + rand() * 0.14, vz: -rand() * 0.3, bounce: 0, rest: false,
      yaw: rand() * Math.PI * 2, tx: (rand() - 0.5) * 0.5, ty: (rand() - 0.5) * 0.5, spin: (rand() - 0.5) * 14,
      color: new THREE.Color(t.colors[Math.floor(rand() * t.colors.length)]) });
  }
}
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p3 = new THREE.Vector3(), _s3 = new THREE.Vector3();
let topsDirty = false;
function updateDecor(dt) {
  if (spray.on) { spray.acc += dt * SPRAY_RATE; const n = Math.floor(spray.acc); if (n) { spawnTops(spray.x, spray.y, n); spray.acc -= n; } }
  for (let n = sprinkles.length - 1; n >= 0; n--) {      // 쿠키 밖에 떨어진 토핑은 작아지며 사라짐
    const sp = sprinkles[n]; if (!sp.stray || !sp.rest) continue;
    sp.life -= dt; sp.sc = Math.max(0, sp.life / 0.5); topsDirty = true;
    if (sp.life <= 0) sprinkles.splice(n, 1);
  }
  for (const sp of sprinkles) {
    if (sp.rest) continue;
    topsDirty = true;
    sp.vz -= 7 * dt; sp.z += sp.vz * dt; sp.yaw += sp.spin * dt;
    const floor = sp.ground + TOPS[sp.type].off * trayS;
    if (sp.z <= floor) {
      if (sp.bounce < 1 && sp.vz < -0.5) { sp.vz = -sp.vz * 0.25; sp.bounce++; sp.spin *= 0.4; sp.z = floor; }
      else {
        sp.z = floor; sp.rest = true; sp.tx *= 0.3; sp.ty *= 0.3;
        const pc = sp.hitPc;
        if (pc && pc.state === 'tray') {                       // 쿠키에 붙임 → 쿠키를 옮기면 같이 따라감
          const [qx, qy] = rot2(sp.x - pc.x, sp.y - pc.y, -pc.rz);
          sp.owner = pc; sp.lx = qx / pc.S; sp.ly = qy / pc.S; sp.lz = (sp.z - pc.z) / pc.S; sp.lyaw = sp.yaw - pc.rz;
        }
      }
    }
  }
  if (topsDirty || sprinkles.some(sp => sp.owner)) { writeTops(); topsDirty = false; }
  for (const pc of dirtyPieces) { pc.tex.needsUpdate = true; pc.paintTex.needsUpdate = true; }
  dirtyPieces.clear();
}
function writeTops(filter = null) {
  {
    const cnt = { rainbow: 0, choco: 0 };
    for (const pc of pieces) pc.mesh.updateMatrix();
    for (const sp of sprinkles) {
      if (filter && !filter(sp)) continue;
      const m = topMesh[sp.type], i = cnt[sp.type]++;
      if (sp.owner) {
        _q.setFromEuler(_e.set(sp.tx, sp.ty, sp.lyaw)); _m4.compose(_p3.set(sp.lx, sp.ly, sp.lz), _q, _s3.setScalar(1));
        _m4.premultiply(sp.owner.mesh.matrix);
      } else {
        _s3.setScalar(trayS * sp.sc);
        _q.setFromEuler(_e.set(sp.tx, sp.ty, sp.yaw)); _m4.compose(_p3.set(sp.x, sp.y, sp.z), _q, _s3);
      }
      m.setMatrixAt(i, _m4); m.setColorAt(i, sp.color);
    }
    for (const k in topMesh) { const m = topMesh[k]; m.count = cnt[k]; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
  }
}
function clearDecor() { sprinkles.length = 0; topsDirty = true; spray.on = false; }

/* ---------- 8-2. 완성(FINISH): 꾸민 쿠키를 이미지로 찍어 내 커서로 ---------- */
let finished = false, picking = false;
const cookieCursor = document.getElementById('cookieCursor');
const cc = { x: innerWidth / 2, y: innerHeight / 2, mx: innerWidth / 2, my: innerHeight / 2, rot: 0, s: 0, vx: 0, t: 0 };
window.addEventListener('pointermove', e => { cc.mx = e.clientX; cc.my = e.clientY; });
// 한 쿠키(같이 찍힌 조각 묶음)를 위에서 정면으로 찍어 투명 배경 PNG로
function snapshotCookie(sid) {
  const items = pieces.filter(p => p.sid === sid && p.state !== 'vanish');
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; const v = new THREE.Vector3();
  for (const pc of items) for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const [cx, cy] = rot2(sx * pc.pw / 2 * pc.S, sy * pc.ph / 2 * pc.S, pc.rz);
    v.set(pc.x + cx, pc.y + cy, 0); pieceGroup.localToWorld(v);
    x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
  }
  const pad = 0.03; x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  const w = x1 - x0, h = y1 - y0, long = 512, RW = Math.round(w >= h ? long : long * w / h), RH = Math.round(w >= h ? long * h / w : long);
  const cam = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, 20);
  cam.position.set((x0 + x1) / 2, (y0 + y1) / 2, 5); cam.lookAt((x0 + x1) / 2, (y0 + y1) / 2, 0);
  const hidden = pieces.filter(p => !items.includes(p) && p.mesh.visible);
  hidden.forEach(p => p.mesh.visible = false);
  const cutVis = cutterGroup.visible; cutterGroup.visible = cutterShadow.visible = false;
  writeTops(sp => sp.owner && items.includes(sp.owner));
  items.forEach(p => p.mat.uniforms.uOutLinear.value = 1);
  const rt = new THREE.WebGLRenderTarget(RW, RH); rt.texture.colorSpace = THREE.SRGBColorSpace;
  renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(pieceScene, cam);
  const buf = new Uint8Array(RW * RH * 4); renderer.readRenderTargetPixels(rt, 0, 0, RW, RH, buf);
  renderer.setRenderTarget(null); renderer.setClearColor(0xffffff, 1); rt.dispose();
  hidden.forEach(p => p.mesh.visible = true); cutterGroup.visible = cutVis; writeTops();
  items.forEach(p => p.mat.uniforms.uOutLinear.value = 0);
  const cv = document.createElement('canvas'); cv.width = RW; cv.height = RH;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(RW, RH);
  for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) {          // 위아래 뒤집고, 가장자리 어두운 테 제거(un-premultiply)
    const si = ((RH - 1 - y) * RW + x) * 4, di = (y * RW + x) * 4, a = buf[si + 3];
    const f = a > 0 && a < 255 ? 255 / a : 1;
    img.data[di] = Math.min(255, buf[si] * f); img.data[di + 1] = Math.min(255, buf[si + 1] * f); img.data[di + 2] = Math.min(255, buf[si + 2] * f); img.data[di + 3] = a;
  }
  ctx.putImageData(img, 0, 0);
  return { url: cv.toDataURL('image/png'), w: RW, h: RH };
}
function startFinish() {
  if (!baked || finished || baking) return;
  if (drag.pc) dropPiece();
  const sids = [...new Set(livePieces().map(p => p.sid))];
  if (!sids.length) return;
  if (sids.length === 1) return finishWith(sids[0]);
  picking = true; pen.down = false; spray.on = false; updateCursor(); refreshHint();
}
function finishWith(sid) {
  const shot = snapshotCookie(sid);
  try { localStorage.setItem('kkotbyeol-cookie-cursor', shot.url); } catch (e) {}   // 다른 페이지에서 이어 쓰기용
  cookieCursor.src = shot.url;
  const sc = COOKIE_CURSOR_PX / Math.max(shot.w, shot.h);
  cookieCursor.style.width = shot.w * sc + 'px'; cookieCursor.style.height = shot.h * sc + 'px';
  picking = false; finished = true; cc.s = 0; cc.t = 0;
  // 선택한 쿠키는 커서 쪽으로 사라지고, 나머지도 정리
  for (const pc of pieces) if (pc.state !== 'vanish') { pc.state = 'vanish'; pc.t = 0; pc.vS = pc.S; }
  clearDecor();
  document.body.classList.add('cookie-cursor');
  updateCursor(); refreshHint();
}
function updateCookieCursor(dt) {
  if (!finished) { if (cc.s > 0) { cc.s = 0; cookieCursor.style.opacity = 0; } return; }
  cc.t += dt;
  const k = 1 - Math.exp(-dt * 16), px = cc.x;
  cc.x += (cc.mx - cc.x) * k; cc.y += (cc.my - cc.y) * k;
  cc.vx = cc.vx * 0.8 + ((cc.x - px) / Math.max(dt, 1e-3)) * 0.2;
  const targetRot = Math.max(-28, Math.min(28, cc.vx * 0.03));
  cc.rot += (targetRot - cc.rot) * (1 - Math.exp(-dt * 10));
  const pop = Math.min(1, cc.t / 0.35), s = pop < 1 ? 1 + Math.sin(pop * Math.PI) * 0.25 * (1 - pop) + (pop - 1) * 0 : 1;
  cc.s = pop * s;
  const bob = Math.sin(cc.t * 2.2) * 2;
  cookieCursor.style.opacity = 1;
  cookieCursor.style.transform = `translate(${cc.x}px, ${cc.y + bob}px) translate(-50%, -50%) rotate(${cc.rot}deg) scale(${cc.s})`;
}

/* ---------- 9. 화면 맞춤 ---------- */
let viewW = 1, viewH = 1, pxPerWorld = 100;
const fingerEl = document.getElementById('finger');
function resize() {
  viewW = window.innerWidth; viewH = window.innerHeight;
  renderer.setSize(viewW, viewH);
  const aspect = viewW / viewH, portrait = aspect < 0.85;
  group.rotation.z = pieceGroup.rotation.z = portrait ? Math.PI / 2 : 0;
  const needW = portrait ? 1.85 : 2.95, needH = portrait ? 2.95 : 1.85;
  const dock = 165 / viewH;
  const vh = Math.max(needH / (1 - dock - 40 / viewH), needW / aspect);
  const dist = vh / 2 / Math.tan(THREE.MathUtils.degToRad(15));
  camera.aspect = aspect; camera.position.set(0, 0, dist);
  camera.lookAt(0, 0, 0); camera.updateProjectionMatrix();
  pxPerWorld = viewH / vh;
  lightLocal.copy(lightWorld).applyAxisAngle(zAxis, -group.rotation.z);
  doughMat.uniforms.uLight.value.copy(lightLocal);
  shadowDir.set(-lightLocal.x, -lightLocal.y).normalize();
  shadowMat.uniforms.uOff.value.copy(shadowDir).multiplyScalar(0.06);
  shadowMat.uniforms.uCOff.value.copy(shadowDir).multiplyScalar(0.01);
  if (typeof updateCursor === 'function' && hintEl) updateCursor();
}
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -T * 0.8), hit = new THREE.Vector3();
function toLocal(cx, cy) {
  ndc.set(cx / viewW * 2 - 1, -(cy / viewH) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  if (!ray.ray.intersectPlane(plane, hit)) return null;
  return group.worldToLocal(hit.clone());
}

/* ---------- 10. 상태 · UI ---------- */
let mode = 'touch', baked = false, baking = false, bakeStage = '', bakeT = 0, resetT = -1, doughOp = 1, opFrom = 1;
const stamp = { x: 0, y: 0, tx: 0, ty: 0, rot: 0, rotT: 0, lift: 0.1, phase: 'hover', t: 0, over: false, ready: false };
const hintEl = document.getElementById('hint'), shapesEl = document.getElementById('shapes'), colorsEl = document.getElementById('colors'), topsEl = document.getElementById('tops');
const segPre = document.getElementById('segPre'), segPost = document.getElementById('segPost'), SEGS = [segPre, segPost];
const chevPre = document.getElementById('chevPre'), chevPost = document.getElementById('chevPost');
const modeBtns = () => document.querySelectorAll('.seg button');
const finishBtn = document.getElementById('finish'), chevFin = document.getElementById('chevFin');
const bakeBtn = document.getElementById('bake'), resetBtn = document.getElementById('reset'), bakeFill = bakeBtn.querySelector('.fill');
function setBakeFill(p) {
  const pct = (Math.max(0, Math.min(1, p)) * 100) + '%';
  bakeFill.style.width = pct;
  bakeBtn.style.setProperty('--p', pct);
}
const SHAPE_NAME = { kk: 'ㄲ', b: 'ㅂ', heart: '하트', flower: '꽃', logo: '로고' };
let flashUntil = 0, hoverGrab = false;

function setHint(t) { if (hintEl.textContent !== t) hintEl.textContent = t; }
function flashHint(t, ms = 2200) { setHint(t); flashUntil = performance.now() + ms; }
function refreshHint() {
  if (performance.now() < flashUntil) return;
  const n = new Set(livePieces().map(p => p.sid)).size;   // 한 번 찍은 것 = 쿠키 1개 (ㄲ은 조각 2개지만 1개)
  if (baking) return setHint(bakeStage === 'gather' ? '남은 반죽은 치우고 조각만 오븐 팬에 올려요…' : `쿠키 ${n}개를 굽는 중… ${Math.round(bakeT / BAKE_DUR * 100)}%`);
  if (finished) return setHint('완성! 이 쿠키가 이제 내 커서예요 · 화면 어디든 데려가 보세요 · 아래 [다시 만들기]로 처음부터');
  if (picking) return setHint('커서로 데려갈 쿠키를 클릭해서 골라주세요');
  if (drag.pc) return setHint('조각이 커서가 됐어요 · 원하는 곳에서 클릭하면 내려놓아요');
  if (baked && mode === 'draw') return setHint('쿠키 위에 초코펜으로 그려요 · 색을 골라요 · DRAW를 다시 누르면 해제');
  if (baked && mode === 'sprinkle') return setHint('누르거나 끌면서 토핑을 뿌려요 · SPRINKLE을 다시 누르면 해제');
  if (baked) return setHint(`쿠키 ${n}개가 구워졌어요! DRAW / SPRINKLE로 꾸미고 FINISH를 눌러요 · 쿠키는 클릭해서 옮길 수 있어요`);
  if (mode === 'touch') return setHint(n ? `꾹 눌러보세요 · 조각을 클릭하면 집어서 옮길 수 있어요 · BAKE를 누르면 조각만 구워져요` : '꾹 눌러보세요 · 누른 채로 끌면 반죽이 밀리고 늘어나요');
  return setHint(`${SHAPE_NAME[curShape]} 커터 · 클릭하면 잘린 조각이 톡 튀어나와요 · 휠(Q/E)로 회전` + (n ? ` · 쿠키 ${n}개` : ''));
}
function placePill() {
  for (const sg of SEGS) {
    const b = sg.querySelector(`button[data-mode="${mode}"]`), pl = sg.querySelector('.pill');
    if (b) { pl.style.width = b.offsetWidth + 'px'; pl.style.transform = `translateX(${b.offsetLeft}px)`; pl.style.opacity = 1; }
    else pl.style.opacity = 0;
  }
}
const DECOR = m => m === 'draw' || m === 'sprinkle';
function setMode(m) {
  if (baking || finished || picking) return;
  if (baked && DECOR(m) && m === mode) m = 'hand';            // 같은 꾸미기 버튼을 다시 누르면 해제 → 쿠키 옮기기
  if (baked && !(DECOR(m) || m === 'hand')) return;
  if (!baked && !(m === 'touch' || m === 'stamp')) return;
  mode = m; finger.down = false; pen.down = false; spray.on = false;
  modeBtns().forEach(b => b.classList.toggle('active', b.dataset.mode === m));
  placePill(); updateCursor(); refreshHint();
}
function cursorPx() {
  if (mode === 'draw') return PEN_R * 2 * trayS * pxPerWorld + 2;
  if (mode === 'sprinkle') return SPRAY_R * 2 * trayS * pxPerWorld;
  return R * 2.3 * pxPerWorld;
}
function updateCursor() {
  const locked = baking || resetT >= 0;
  document.body.classList.toggle('baking', baking);
  stage.className = (locked || finished) ? 'locked' : drag.pc ? 'carry' : hoverGrab ? 'grab' : (mode === 'hand' || picking) ? 'locked' : mode;
  const ringOn = !locked && !finished && !picking && finger.over && !hoverGrab && !drag.pc && baked && DECOR(mode);
  fingerEl.classList.toggle('on', ringOn);
  fingerEl.classList.toggle('pen', mode === 'draw'); fingerEl.classList.toggle('spray', mode === 'sprinkle');
  const cs = cursorPx(); fingerEl.style.width = fingerEl.style.height = cs + 'px'; fingerEl.style.margin = `${-cs / 2}px 0 0 ${-cs / 2}px`;
  fingerEl.style.setProperty('--pen', `rgb(${penColor.join(',')})`);
  cutterGroup.visible = cutterShadow.visible = !locked && !baked && mode === 'stamp' && stamp.over && !hoverGrab && !drag.pc;
  shapesEl.classList.toggle('on', !locked && !baked && mode === 'stamp');
  colorsEl?.classList.toggle('on', !locked && baked && !finished && !picking && mode === 'draw');
  topsEl?.classList.toggle('on', !locked && baked && !finished && !picking && mode === 'sprinkle');
  // 굽기 전: TOUCH · STAMP · BAKE. 구운 뒤: DRAW · SPRINKLE · FINISH. 리셋 아이콘은 항상 버튼 옆에.
  segPre.classList.toggle('collapsed', baked); bakeBtn.classList.toggle('gone', baked);
  segPost.classList.toggle('collapsed', !baked);
  if (finishBtn) finishBtn.disabled = picking;
  for (const sg of SEGS) sg.classList.toggle('disabled', baking);
  modeBtns().forEach(b => b.disabled = baking);
  bakeBtn.classList.toggle('done', baked);
  bakeBtn.disabled = locked || baked;
  bakeBtn.classList.toggle('wait', !locked && !baked && livePieces().length === 0);
}
colorsEl.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
  penColor = hexRGB(b.dataset.color); colorsEl.querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b)); updateCursor(); });
topsEl.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
  topType = b.dataset.top; topsEl.querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b)); });
for (const sg of SEGS) sg.addEventListener('click', e => { const b = e.target.closest('button'); if (b) setMode(b.dataset.mode); });
shapesEl.addEventListener('click', e => { const b = e.target.closest('button'); if (b && selectShape(b.dataset.shape)) refreshHint(); });
bakeBtn.addEventListener('click', startBake);
resetBtn.addEventListener('click', startReset);
const topResetBtn = document.getElementById('topReset');
if (topResetBtn) topResetBtn.addEventListener('click', startReset);
if (finishBtn) finishBtn.addEventListener('click', startFinish);

function startBake() {
  if (baked || baking || resetT >= 0) return;
  const list = livePieces();
  if (!list.length) {
    flashHint('먼저 STAMP로 모양을 찍어 조각을 만들어 주세요 — 굽기는 잘라낸 조각에만 적용돼요');
    bakeBtn.classList.remove('nudge'); void bakeBtn.offsetWidth; bakeBtn.classList.add('nudge');
    return;
  }
  if (drag.pc) dropPiece();
  finger.down = false; baking = true; bakeStage = 'gather'; bakeT = 0; flashUntil = 0;
  // 같은 커터로 찍힌 조각(ㄲ의 ㄱ 두 개 등)은 한 묶음으로, 원래 배치대로 다시 모아 화면 기준으로 줄 맞춤
  const portrait = group.rotation.z !== 0, availW = portrait ? 1.7 : 2.6, availH = portrait ? 2.6 : 1.5, gap = 0.09;
  const units = [];
  for (const pc of list) {
    let u = units.find(u => u.sid === pc.sid);
    if (!u) units.push(u = { sid: pc.sid, items: [], x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 });
    u.items.push(pc);
    u.x0 = Math.min(u.x0, pc.lcx - pc.pw / 2); u.x1 = Math.max(u.x1, pc.lcx + pc.pw / 2);
    u.y0 = Math.min(u.y0, pc.lcy - pc.ph / 2); u.y1 = Math.max(u.y1, pc.lcy + pc.ph / 2);
  }
  const cellW = Math.max(...units.map(u => u.x1 - u.x0)) + gap, cellH = Math.max(...units.map(u => u.y1 - u.y0)) + gap;
  let best = null;
  for (let cols = 1; cols <= units.length; cols++) {
    const rows = Math.ceil(units.length / cols), sc = Math.min(1.8, availW / (cols * cellW), availH / (rows * cellH));
    if (!best || sc > best.sc + 1e-6) best = { cols, rows, sc };
  }
  const { cols, rows, sc } = best;
  let order = 0;
  units.forEach((u, n) => {
    const r = Math.floor(n / cols), cIdx = n % cols, inRow = Math.min(cols, units.length - r * cols);
    const ux = (cIdx - (inRow - 1) / 2) * cellW * sc, uy = ((rows - 1) / 2 - r) * cellH * sc;
    const mx = (u.x0 + u.x1) / 2, my = (u.y0 + u.y1) / 2;
    for (const pc of u.items) {
      const [lx, ly] = rot2(ux + (pc.lcx - mx) * sc, uy + (pc.lcy - my) * sc, -group.rotation.z);
      pc.g0 = { x: pc.x, y: pc.y, z: pc.z, rz: pc.rz, S: pc.S, surf: pc.surf, tx: pc.tiltX, ty: pc.tiltY };
      pc.gx = lx; pc.gy = ly; pc.gz = 0.002 + (order++) * 0.0004; pc.gS = sc; trayS = sc;
      let target = -group.rotation.z; while (target - pc.rz > Math.PI) target -= 2 * Math.PI; while (target - pc.rz < -Math.PI) target += 2 * Math.PI;
      pc.grz = target; pc.ex = lx; pc.ey = ly; pc.ez = pc.gz;
      pc.state = 'gather'; pc.t = 0;
    }
  });
  updateCursor(); refreshHint();
}
function startReset() {
  baking = false; baked = false; bakeStage = ''; finger.down = false; flashUntil = 0;
  clearDecor(); pen.down = false; drag.pc = null; hoverGrab = false; finished = false; picking = false; document.body.classList.remove('cookie-cursor'); mode = 'touch'; modeBtns().forEach(b => b.classList.toggle('active', b.dataset.mode === 'touch')); setTimeout(placePill, 360);
  Pfrom = P.slice(); E.fill(0); V.fill(0); ebox.on = false;
  opFrom = doughOp; resetT = 0;
  for (const pc of pieces) if (pc.state !== 'vanish') { pc.state = 'vanish'; pc.t = 0; pc.vS = pc.S; }
  stamp.phase = 'hover'; stamp.lift = 0.1; setBakeFill(0);
  updateCursor(); refreshHint();
}

/* 포인터 입력 */
const el = renderer.domElement;
const pen = { down: false, last: null };
el.addEventListener('pointerdown', e => {
  if (baking || resetT >= 0) return;
  el.setPointerCapture(e.pointerId);
  const p = toLocal(e.clientX, e.clientY); if (!p) return;
  if (finished) return;
  if (picking) { const hit = pieceAt(p.x, p.y, ['tray']); if (hit) finishWith(hit.pc.sid); return; }   // FINISH: 고른 쿠키를 커서로
  if (drag.pc) { dropPiece(); updateCursor(); refreshHint(); return; }          // 커서가 된 조각을 클릭한 곳에 내려놓기
  if (canGrab() && grabPiece(p, e)) { hoverGrab = false; updateCursor(); refreshHint(); return; }   // 조각을 클릭하면 집어서 내 커서로
  if (baked) {
    if (mode === 'draw') { pen.down = true; pen.last = p; penDot(p.x, p.y); }
    else if (mode === 'sprinkle') { spray.on = true; spray.x = p.x; spray.y = p.y; spray.acc = 0; spawnTops(p.x, p.y, 10); }
    finger.over = true; moveFingerEl(e.clientX, e.clientY); updateCursor();
    return;
  }
  if (mode === 'touch') {
    finger.down = true; finger.over = true; finger.a = 0;
    finger.x = finger.tx = p.x; finger.y = finger.ty = p.y;
    pushRadial(p.x, p.y, R, 0.85);                       // 찍는 순간 주변이 바깥으로 퍼짐 (가장자리면 테두리가 밀려남)
    carve(p.x, p.y, R * 0.9, 0.3);                        // 톡 찍기만 해도 자국이 남음
    const [fi, fj] = w2t(p.x, p.y), ex = Math.ceil(2.5 * R / TEX);
    growE(Math.floor(fi - ex), Math.ceil(fi + ex), Math.floor(fj - ex), Math.ceil(fj + ex));
    fingerEl.classList.add('down'); moveFingerEl(e.clientX, e.clientY);
  } else if (stamp.phase === 'hover') {
    stamp.over = true; stamp.tx = stamp.x = p.x; stamp.ty = stamp.y = p.y; stamp.ready = true;
    stamp.phase = 'down'; stamp.t = 0;
  }
  updateCursor();
});
el.addEventListener('pointermove', e => {
  const p = toLocal(e.clientX, e.clientY); if (!p) return;
  finger.over = stamp.over = true;
  if (drag.pc) { drag.tx = p.x; drag.ty = p.y; updateCursor(); return; }
  { const hg = (picking && !!pieceAt(p.x, p.y, ['tray'])) || (canGrab() && !finger.down && !!pieceAt(p.x, p.y, GRAB_STATES)); hoverGrab = hg; }
  if (picking || finished) { updateCursor(); return; }
  if (DECOR(mode)) {
    moveFingerEl(e.clientX, e.clientY);
    if (pen.down) { penLine(pen.last, p); pen.last = p; }
    if (spray.on) { spray.x = p.x; spray.y = p.y; }
  } else if (mode === 'touch') {
    finger.tx = p.x; finger.ty = p.y; if (!finger.down) moveFingerEl(e.clientX, e.clientY);
  }
  else if (mode === 'stamp') { stamp.tx = p.x; stamp.ty = p.y; if (!stamp.ready) { stamp.x = p.x; stamp.y = p.y; stamp.ready = true; } }
  updateCursor();
});
const endPress = e => {
  if (drag.pc && !drag.carry) {                       // 짧게 클릭 → 커서처럼 계속 따라다님 / 끌었다 놓기 → 그 자리에 내려놓음
    const moved = e && e.clientX !== undefined ? Math.hypot(e.clientX - drag.downX, e.clientY - drag.downY) : 99;
    if (e && e.type === 'pointerup' && moved < 8) { drag.carry = true; refreshHint(); return; }
    dropPiece(); updateCursor(); refreshHint(); return;
  }
  if (drag.pc) return; pen.down = false; spray.on = false; if (finger.down && mode === 'touch') carve(finger.x, finger.y, R * 0.9, 0.12 * finger.a); finger.down = false; fingerEl.classList.remove('down'); if (e && e.clientX !== undefined) moveFingerEl(e.clientX, e.clientY); };
el.addEventListener('pointerup', endPress);
el.addEventListener('pointercancel', endPress);
el.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !finger.down) { finger.over = stamp.over = false; updateCursor(); } });
el.addEventListener('pointerenter', () => { finger.over = stamp.over = true; updateCursor(); });
function moveFingerEl(x, y) { fingerEl.style.left = x + 'px'; fingerEl.style.top = y + 'px'; }
const _fp = new THREE.Vector3();
function fingerToScreen() {   // 누르는 동안 링은 반죽에 실제로 박힌 손가락 위치에 머묾 → 끌려오는 무게감이 보임
  _fp.set(finger.x, finger.y, T * 0.8); group.localToWorld(_fp); _fp.project(camera);
  moveFingerEl((_fp.x * 0.5 + 0.5) * viewW, (-_fp.y * 0.5 + 0.5) * viewH);
}
el.addEventListener('wheel', e => { if (mode !== 'stamp') return; e.preventDefault(); stamp.rotT += Math.sign(e.deltaY) * Math.PI / 12; }, { passive: false });
window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === '1') setMode('touch'); else if (k === '2') setMode('stamp'); else if (k === '3') setMode('draw'); else if (k === '4') setMode('sprinkle');
  else if (k === 'b') startBake(); else if (k === 'r') startReset();
  else if (k === 'f') startFinish();
  else if (k === 'escape' && drag.pc) { dropPiece(); updateCursor(); refreshHint(); }
  else if (k === 'q') stamp.rotT -= Math.PI / 12; else if (k === 'e') stamp.rotT += Math.PI / 12;
});

/* 로고 이미지 끌어다 놓기 → '로고' 커터 추가 */
const dropEl = document.getElementById('drop');
window.addEventListener('dragover', e => { e.preventDefault(); dropEl.classList.add('on'); });
window.addEventListener('dragleave', e => { if (e.relatedTarget === null) dropEl.classList.remove('on'); });
window.addEventListener('drop', e => {
  e.preventDefault(); dropEl.classList.remove('on');
  const f = [...(e.dataTransfer?.files || [])].find(f => f.type.startsWith('image/')); if (!f) return;
  const url = URL.createObjectURL(f), img = new Image();
  img.onload = () => {
    const pad = 32, s = computeShape(ctx => {
      const bw = CW - pad * 2, bh = CH - pad * 2, sc = Math.min(bw / img.width, bh / img.height);
      const w = img.width * sc, h = img.height * sc;
      ctx.drawImage(img, pad + (bw - w) / 2, pad + (bh - h) / 2, w, h);
    });
    URL.revokeObjectURL(url);
    if (!s) return flashHint('로고 모양을 인식하지 못했어요 (투명 배경의 진한 색 로고 PNG를 권장해요)', 3000);
    shapeCache.logo = s;
    if (!shapesEl.querySelector('[data-shape="logo"]')) {
      const b = document.createElement('button'); b.dataset.shape = 'logo'; b.className = 'logo'; b.title = '내 로고'; b.textContent = 'LOGO';
      shapesEl.appendChild(b);
    }
    selectShape('logo'); setMode('stamp');
    flashHint('새 로고 커터가 추가됐어요 · 클릭해서 찍어보세요');
  };
  img.src = url;
});

/* ---------- 11. 매 프레임 ---------- */
function compose() {
  if (dirty.i1 < 0) return;
  const lim = 0.05 * T;
  for (let j = dirty.j0; j <= dirty.j1; j++) {
    let k = j * NX + dirty.i0;
    for (let i = dirty.i0; i <= dirty.i1; i++, k++) {
      const p = P[k]; let v = p + E[k];
      if (p > 0.2 * T && v < lim) v = lim;
      D[k] = v;
    }
  }
  dirty.i0 = dirty.j0 = 1e9; dirty.i1 = dirty.j1 = -1;
  hTex.needsUpdate = true;
}
function updateFinger(dt) {
  if (!finger.down || mode !== 'touch') { finger.a = Math.max(0, finger.a - dt * 6); return; }
  // 찍는 순간 쑥 들어가고(빠른 단계), 계속 누르면 천천히 더 깊어짐(느린 단계)
  finger.a += finger.a < 0.75 ? (0.8 - finger.a) * (1 - Math.exp(-dt * 22)) : (1 - finger.a) * (1 - Math.exp(-dt * 2.5));
  // 끈적한 저항: 일정 이상 당겨야 움직이고, 최대 속도가 제한되어 커서보다 늦게 끌려옴
  const STICK = CFG.DRAG_STICK, MAXV = CFG.DRAG_MAX_SPEED;
  const px = finger.x, py = finger.y, ddx = finger.tx - px, ddy = finger.ty - py, pull = Math.hypot(ddx, ddy);
  let nx = px, ny = py;
  if (pull > STICK && finger.a > 0.2) {
    const step = Math.min((pull - STICK * 0.6) * (1 - Math.exp(-dt * 14)), MAXV * dt);
    nx = px + ddx / pull * step; ny = py + ddy / pull * step;
  }
  const mx = nx - px, my = ny - py, dist = Math.hypot(mx, my);
  if (dist > 1e-5) {
    const n = Math.ceil(dist / (R * 0.2)), sx = mx / n, sy = my / n, sl = dist / n;
    for (let s = 1; s <= n; s++) {
      const x = px + sx * s, y = py + sy * s;
      smudge(x, y, sx, sy, R, 0.45);                                   // 끌면 반죽이 따라 늘어남
      pushRadial(x, y, R, 0.25 * sl / R);
      carve(x, y, R * 0.92, Math.min(0.6, 1.7 * sl / R) * finger.a, sx, sy, 1.7);   // 앞으로 반죽이 밀려 쌓임
    }
  }
  finger.x = nx; finger.y = ny;
  carve(nx, ny, R * 0.9, 0.9 * dt * finger.a);   // 오래 누를수록 깊어짐
  pushRadial(nx, ny, R, 1.3 * dt * finger.a);    // 누르는 동안 주변이 천천히 퍼짐
  fingerToScreen();
}
function updateStamp(dt) {
  stamp.rot += (stamp.rotT - stamp.rot) * (1 - Math.exp(-dt * 14));
  const HOVER = 0.1;
  if (stamp.phase === 'hover') {
    const k = 1 - Math.exp(-dt * 24);
    stamp.x += (stamp.tx - stamp.x) * k; stamp.y += (stamp.ty - stamp.y) * k;
    stamp.lift += (HOVER - stamp.lift) * (1 - Math.exp(-dt * 10));
  } else {
    stamp.t += dt;
    if (stamp.phase === 'down') {
      const u = Math.min(1, stamp.t / 0.14); stamp.lift = HOVER - (HOVER + T * 0.8) * u * u;   // 반죽 속으로 푹
      if (u >= 1) {
        const cr = stamp.rot - group.rotation.z;
        const made = cutStamp(stamp.x, stamp.y, cr).map(createPiece), sid = ++stampSerial;
        made.forEach(pc => pc.sid = sid);
        launchPieces(made, stamp.x, stamp.y);
        stamp.phase = 'hold'; stamp.t = 0; updateCursor(); refreshHint();
      }
    } else if (stamp.phase === 'hold') {
      stamp.lift = -T * 0.8; if (stamp.t > 0.1) { stamp.phase = 'up'; stamp.t = 0; }
    } else if (stamp.phase === 'up') {
      const u = Math.min(1, stamp.t / 0.26); stamp.lift = -T * 0.8 + (HOVER + T * 0.8) * (1 - Math.pow(1 - u, 3));
      if (u >= 1) stamp.phase = 'hover';
    }
  }
  const cr = stamp.rot - group.rotation.z, lp = Math.max(0, stamp.lift);   // 세로 화면에서도 모양이 똑바로
  cutterGroup.position.set(stamp.x, stamp.y, T * 1.05 + stamp.lift);           // 벽 아랫날 높이
  cutterGroup.rotation.set(0.34 * Math.min(1, lp / HOVER), 0, cr);           // 들고 있을 땐 살짝 기울어 벽이 보임
  cutterShadow.position.set(stamp.x, stamp.y, T * 1.1);
  cutterShadow.rotation.z = cr;
  const L = lightWorld.clone().applyAxisAngle(zAxis, -stamp.rot);
  _v2.set(-L.x, -L.y).multiplyScalar(0.02 + lp * 0.6 + CUT_H * 0.35);
  cutterShadowMat.uniforms.uOff.value.copy(_v2);
  cutterShadowMat.uniforms.uBlur.value = 0.004 + lp * 0.08;
  cutterShadowMat.uniforms.uAlpha.value = 0.3 - lp * 1.1;
}
function updateBakeReset(dt) {
  if (baking) {
    bakeT += dt;
    const total = GATHER_DUR + BAKE_DUR;
    if (bakeStage === 'gather') {
      doughOp = 1 - ease(Math.min(1, bakeT / 0.9));               // 남은 반죽은 사라짐
      setBakeFill(bakeT / total);
      if (bakeT >= GATHER_DUR) { bakeStage = 'bake'; bakeT = 0; }
    } else {
      const u = Math.min(1, bakeT / BAKE_DUR), b = ease(u);
      const rise = 1 + 0.12 * THREE.MathUtils.smoothstep(b, 0.1, 0.7);
      for (const pc of pieces) { pc.mat.uniforms.uBake.value = b; pc.mat.uniforms.uRise.value = rise; pc.smat.uniforms.uRise.value = rise; }
      setBakeFill((GATHER_DUR + bakeT) / total);
      if (u >= 1) { baking = false; baked = true; bakeStage = ''; setMode('hand'); flashUntil = 0; refreshHint(); setTimeout(placePill, 380); }   // 다 구워지면 꾸미기 단계
    }
    refreshHint();
  }
  if (resetT >= 0) {
    resetT += dt;
    const u = ease(Math.min(1, resetT / RESET_DUR));
    for (let k = 0; k < N; k++) P[k] = Pfrom[k] + (P0[k] - Pfrom[k]) * u;
    markDirty(0, NX - 1, 0, NY - 1);
    doughOp = opFrom + (1 - opFrom) * u;
    if (resetT >= RESET_DUR) { resetT = -1; Pfrom = null; updateCursor(); refreshHint(); }
  }
  doughMat.uniforms.uOpacity.value = doughOp; shadowMat.uniforms.uOpacity.value = doughOp;
  doughMesh.visible = shadowMesh.visible = doughOp > 0.003;
}

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  updateFinger(dt);
  simulateElastic(dt);
  updateStamp(dt);
  updatePieces(dt);
  updateBakeReset(dt);
  updateDecor(dt);
  updateCookieCursor(dt);
  compose();
  if (flashUntil && performance.now() > flashUntil) { flashUntil = 0; refreshHint(); }
  renderer.clear();
  renderer.render(scene, camera);
  renderer.clearDepth();
  renderer.render(pieceScene, camera);     // 조각은 반죽 위에 따로 그림
  requestAnimationFrame(frame);
}

/* ---------- 시작 ---------- */
const loadImg = src => new Promise(res => { if (!src) return res(null); const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src; });
Promise.all([loadImg(MASK_SRC), loadImg(OUTLINE_SRC)]).then(([maskImg, outlineImg]) => {
  buildDough(maskImg, outlineImg); P.set(P0); h0Tex.needsUpdate = true; radialTex.needsUpdate = true; selectShape('kk'); sdfTex.needsUpdate = true;
  markDirty(0, NX - 1, 0, NY - 1); compose();
  window.addEventListener('resize', () => { resize(); placePill(); });
  resize(); placePill(); refreshHint(); updateCursor();
  requestAnimationFrame(frame);
});

// 개발용: 브라우저 콘솔에서 window.__dough 로 상태 확인/조작 가능
window.__dough = { scr: i => { const pc = pieces[i], v = new THREE.Vector3(pc.x, pc.y, pc.z); pieceGroup.localToWorld(v); v.project(camera); return [(v.x * 0.5 + 0.5) * viewW, (-v.y * 0.5 + 0.5) * viewH, pc.state]; }, pieces, startBake, startReset, setMode, selectShape, toLocal,
  finishBake: () => { if (baking) { if (bakeStage === 'gather') bakeT = GATHER_DUR; else bakeT = BAKE_DUR; } },
  scrubBake: (p) => {
    if (!baking) return false;
    const total = GATHER_DUR + BAKE_DUR, clamped = Math.max(0, Math.min(0.98, p)), t = clamped * total;
    if (t < GATHER_DUR) { bakeStage = 'gather'; bakeT = t; }
    else { bakeStage = 'bake'; bakeT = t - GATHER_DUR; }
    setBakeFill(clamped);
    return true;
  } };
