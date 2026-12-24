// How many px one rem is. index.html sizes the whole UI by it: 1/72 of the height, or of the width on an upright phone.
let px = 0;
export const rems = () => (px ||= parseFloat(getComputedStyle(document.documentElement).fontSize));
addEventListener('resize', () => { px = 0; });
