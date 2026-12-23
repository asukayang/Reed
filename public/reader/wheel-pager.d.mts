export function createWheelPager(options: {
  turn(direction: number): void;
  blocked?(): boolean;
  now?(): number;
}): (event: WheelEvent) => void;
