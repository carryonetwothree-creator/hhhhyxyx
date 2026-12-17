/**
 * pet.js — 页面内嵌的可爱宠物 SVG，复刻安卓 CutePet.kt 的视觉语言。
 * 20 种程序化猫/狗：猫耳/狗耳、三种眼睛、腮红、蝴蝶结/围巾/小花/星星配饰、开心飘爱心。
 * 纯 SVG 无外部资源，PWA 离线也能显示。只用于 UI 装饰，不参与任何业务逻辑。
 */

const FURS = ['#FFE4EC', '#FFF0C4', '#DFF5E8', '#EDE3FC', '#FFDCC4', '#DFEBFF'];
const BGS = ['#FFE9F0', '#E8F8F1', '#F1EBFC', '#FFF4DC', '#FFEDE2', '#EAF3FF'];
const INK = '#5A4A4A';

function variant(index) {
  const i = ((index % 20) + 20) % 20;
  return {
    i,
    cat: i % 2 === 0,
    fur: FURS[i % FURS.length],
    bg: BGS[Math.floor(i / 2) % BGS.length],
    eye: i % 3,
    acc: Math.floor(i / 3) % 4,
    happy: i % 4 === 0
  };
}

/** 生成一只宠物的 SVG 字符串（viewBox 100x100） */
export function petSvg(index) {
  const v = variant(index);
  const cx = 50, cy = 54, r = 26;
  const ears = v.cat
    ? `<path d="M${cx - 21} ${cy - 15} L${cx - 24} ${cy - 40} L${cx - 6} ${cy - 25} Z" fill="${v.fur}"/>
       <path d="M${cx - 20} ${cy - 18} L${cx - 22} ${cy - 34} L${cx - 10} ${cy - 24} Z" fill="#FFC0D0"/>
       <path d="M${cx + 21} ${cy - 15} L${cx + 24} ${cy - 40} L${cx + 6} ${cy - 25} Z" fill="${v.fur}"/>
       <path d="M${cx + 20} ${cy - 18} L${cx + 22} ${cy - 34} L${cx + 10} ${cy - 24} Z" fill="#FFC0D0"/>`
    : `<ellipse cx="${cx - 24}" cy="${cy - 6}" rx="8" ry="15" fill="#E8C9A8"/>
       <ellipse cx="${cx + 24}" cy="${cy - 6}" rx="8" ry="15" fill="#E8C9A8"/>`;

  let eyes = '';
  if (v.eye === 0) {
    eyes = `<circle cx="${cx - 10}" cy="${cy - 3}" r="3" fill="${INK}"/><circle cx="${cx + 10}" cy="${cy - 3}" r="3" fill="${INK}"/>
            <circle cx="${cx - 9}" cy="${cy - 4}" r="1" fill="#fff"/><circle cx="${cx + 11}" cy="${cy - 4}" r="1" fill="#fff"/>`;
  } else if (v.eye === 1) {
    eyes = `<path d="M${cx - 14} ${cy - 3} Q${cx - 10} ${cy - 8} ${cx - 6} ${cy - 3}" stroke="${INK}" stroke-width="1.8" fill="none" stroke-linecap="round"/>
            <path d="M${cx + 6} ${cy - 3} Q${cx + 10} ${cy - 8} ${cx + 14} ${cy - 3}" stroke="${INK}" stroke-width="1.8" fill="none" stroke-linecap="round"/>`;
  } else {
    eyes = `<ellipse cx="${cx - 10}" cy="${cy - 3}" rx="4" ry="5" fill="${INK}"/><ellipse cx="${cx + 10}" cy="${cy - 3}" rx="4" ry="5" fill="${INK}"/>
            <circle cx="${cx - 11.5}" cy="${cy - 5}" r="1.6" fill="#fff"/><circle cx="${cx + 8.5}" cy="${cy - 5}" r="1.6" fill="#fff"/>`;
  }

  let acc = '';
  if (v.acc === 0) {
    acc = `<ellipse cx="${cx + 15}" cy="${cy - 19}" rx="7" ry="4" fill="#FF9EB5"/>
           <ellipse cx="${cx + 25}" cy="${cy - 19}" rx="7" ry="4" fill="#FF9EB5"/>
           <circle cx="${cx + 20}" cy="${cy - 19}" r="3.5" fill="#FFB9CA"/>`;
  } else if (v.acc === 1) {
    acc = `<rect x="${cx - 22}" y="${cy + 18}" width="44" height="8" rx="4" fill="#A8E6CF"/>
           <rect x="${cx + 12}" y="${cy + 22}" width="9" height="18" rx="4" fill="#A8E6CF"/>`;
  } else if (v.acc === 2) {
    let petals = '';
    for (let k = 0; k < 5; k++) {
      const a = k * 72 * Math.PI / 180;
      petals += `<circle cx="${cx - 20 + Math.cos(a) * 6}" cy="${cy - 19 + Math.sin(a) * 6}" r="4" fill="#C9A8F0"/>`;
    }
    acc = petals + `<circle cx="${cx - 20}" cy="${cy - 19}" r="3.5" fill="#FFE7A8"/>`;
  } else {
    let pts = '';
    for (let k = 0; k < 10; k++) {
      const a = (-90 + k * 36) * Math.PI / 180;
      const rr = k % 2 === 0 ? 8 : 3.6;
      pts += `${cx + 21 + Math.cos(a) * rr},${cy - 19 + Math.sin(a) * rr} `;
    }
    acc = `<polygon points="${pts.trim()}" fill="#FFE7A8"/>`;
  }

  const heart = v.happy
    ? `<path d="M${cx + 30} ${cy - 30} c-5,-5 -12,1 -6,8 l6,6 l6,-6 c6,-7 -1,-13 -6,-8 z" fill="#FF8FA8"/>`
    : '';

  return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <circle cx="50" cy="52" r="46" fill="${v.bg}"/>
    <circle cx="45" cy="46" r="38" fill="#ffffff" opacity="0.45"/>
    ${ears}
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${v.fur}"/>
    <ellipse cx="${cx - 24}" cy="${cy + 5}" rx="6" ry="3.5" fill="#FFB6C4" opacity="0.8"/>
    <ellipse cx="${cx + 24}" cy="${cy + 5}" rx="6" ry="3.5" fill="#FFB6C4" opacity="0.8"/>
    ${eyes}
    <ellipse cx="${cx}" cy="${cy + 6}" rx="2.6" ry="2" fill="${v.cat ? '#FF8FA8' : INK}"/>
    <path d="M${cx} ${cy + 8} Q${cx - 5} ${cy + 15} ${cx - 9} ${cy + 10} M${cx} ${cy + 8} Q${cx + 5} ${cy + 15} ${cx + 9} ${cy + 10}" stroke="${INK}" stroke-width="1.5" fill="none" stroke-linecap="round" opacity="0.85"/>
    <ellipse cx="${cx - 20}" cy="${cy + 22}" rx="7" ry="4.5" fill="${v.fur}"/>
    <ellipse cx="${cx + 20}" cy="${cy + 22}" rx="7" ry="4.5" fill="${v.fur}"/>
    ${acc}${heart}
  </svg>`;
}

/** 生成内嵌宠物的 HTMLElement（带呼吸动画由 CSS 控制） */
export function petEl(index, className = '') {
  const wrap = document.createElement('span');
  wrap.className = 'pet-svg' + (className ? ' ' + className : '');
  wrap.innerHTML = petSvg(index);
  return wrap;
}
