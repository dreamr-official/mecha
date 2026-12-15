import { BRIEFING_SECONDS, clamp } from '@mach/shared';

// Camera offsets in formation space: starboard, up, aft. The radio track
// has one six-second slot per cut so late joiners can seek straight in.
const cuts = [
  ['LAST LIGHT', 'At dusk the whole valley went dark. Then a phone rang in the tower.',
    -140,115,195, -42,32,95, 49],
  ['01  /  OPEN LINE', 'My little sister. Calling from the last train out of the valley.',
    21,2,-24, 16,5,15, 42],
  ['02  /  RED SPAN', 'She asked me to leave the porch light on. Then I heard the brakes.',
    5,112,15, -12,53,35, 46],
  ['03  /  BLACKOUT', 'The brakes failed. The train is heading straight for a broken bridge.',
    -46,9,56, -12,1,21, 52],
  ['04  /  THE SUMMIT', 'Only the summit can switch the tracks. The storm closes it in minutes.',
    -15,-4,-21, 32,4,-27, 40],
  ['05  /  FOUR CONTRACTS', 'Four of you answered. The company will pay you to save the freight line instead.',
    58,38,90, -46,25,73, 56],
  ['06  /  THE DEAL', 'Highest score at the summit controls the switch. The others get nothing.',
    -29,4,10, -15,1,-18, 37],
  ['07  /  TWO SIGNALS', 'Fly between the lights at two relays. That unlocks the summit.',
    10,76,55, 24,8,47, 53],
  ['08  /  PRIVATE CHANNEL', 'If you win, forget the money. Throw the switch. Bring her home.',
    19,1,15, 12,3,-14, 44],
  ['LAST LIGHT', 'Two signals. Cross alive. Highest score wins. Go!',
    -28,43,77, 0,10,32, 59],
] as const;

const breakaway = [
  ['BREAKAWAY', 'Tower to Echo. Are you seeing that light on the lake?'],
  ['01  /  MIRROR LAKE', 'Yeah. Two short, one long. Wait a second. That’s a distress call.'],
  ['02  /  MISSING', 'That’s my brother’s call sign. He went down out here last winter.'],
  ['03  /  THE SEARCH', 'I flew that search, Mara. There was nothing left of his plane.'],
  ['04  /  OPEN CHANNEL', 'Listen. There’s a voice under the static. He’s still out there.'],
  ['05  /  CONTACT', 'Three more jets, coming in low. Who else got the message?'],
  ['06  /  THE CONTRACT', 'All four of you. Rescue control goes to the highest score.'],
  ['07  /  NO FORMATION', 'So much for flying together. Tell the others I’m breaking off.'],
  ['08  /  PRIVATE CHANNEL', 'Echo? When you find him… tell him I got his dog.'],
  ['BREAKAWAY', 'Copy that. Seventy-eight seconds. Every pilot for themselves.'],
] as const;

export function shot(time: number,arena=false) {
  const elapsed = clamp(time+BRIEFING_SECONDS,0,BRIEFING_SECONDS);
  const index = Math.min(cuts.length-1,Math.floor(elapsed/6));
  const [title,line,x,y,z,endX,endY,endZ,fov] = cuts[index];
  const u = elapsed/6-index;
  if (arena && index===2) return {title:breakaway[index][0],line:breakaway[index][1],index,u,
    fov:49,x:54-36*u,y:26-20*u,z:67-18*u};
  return { title:arena ? breakaway[index][0] : title,line:arena ? breakaway[index][1] : line,
    index,u,fov,x:x+(endX-x)*u,y:y+(endY-y)*u,z:z+(endZ-z)*u };
}
