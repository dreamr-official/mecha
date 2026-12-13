/** The control reference shown in settings. Mirrors client/src/core/Input.ts. */
export interface Binding {
  action: string;
  keys: string[];
}

export function bindings(invertPitch: boolean): Binding[] {
  return [
    { action: 'Nose down', keys: invertPitch ? ['S', '↓'] : ['W', '↑'] },
    { action: 'Nose up', keys: invertPitch ? ['W', '↑'] : ['S', '↓'] },
    { action: 'Roll left', keys: ['A', '←'] },
    { action: 'Roll right', keys: ['D', '→'] },
    { action: 'Yaw left', keys: ['Q'] },
    { action: 'Yaw right', keys: ['E'] },
    { action: 'Throttle up', keys: ['R'] },
    { action: 'Throttle down', keys: ['F'] },
    { action: 'Afterburner', keys: ['Shift'] },
    { action: 'Airbrake', keys: ['X'] },
    { action: 'Cannon', keys: ['Space'] },
    { action: 'Missile', keys: ['Ctrl'] },
    { action: 'Flares', keys: ['G'] },
    { action: 'Pause, settings', keys: ['Esc'] },
  ];
}
