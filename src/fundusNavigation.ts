export type Point = [number, number];

export function svgPoints(points: Point[]) {
  return points.map(([x, y]) => `${x},${y}`).join(" ");
}

function squaredDistance([x, y]: Point, [a, b]: Point) {
  return (x - a) ** 2 + (y - b) ** 2;
}

export function scanStrip(first: Point[], second: Point[]) {
  const same = squaredDistance(first[0], second[0]) + squaredDistance(first.at(-1)!, second.at(-1)!);
  const reversed = squaredDistance(first[0], second.at(-1)!) + squaredDistance(first.at(-1)!, second[0]);
  return svgPoints([...first, ...(same <= reversed ? second.slice().reverse() : second)]);
}

export function nearestScan(point: Point, scans: { index: number; points: Point[] }[]) {
  let nearest: number | undefined;
  let best = Infinity;
  for (const scan of scans) {
    for (let index = 1; index < scan.points.length; index++) {
      const [x, y] = scan.points[index - 1];
      const [endX, endY] = scan.points[index];
      const dx = endX - x;
      const dy = endY - y;
      const lengthSquared = dx * dx + dy * dy;
      const projection = lengthSquared ? ((point[0] - x) * dx + (point[1] - y) * dy) / lengthSquared : 0;
      const fraction = Math.max(0, Math.min(1, projection));
      const distance = squaredDistance(point, [x + fraction * dx, y + fraction * dy]);
      if (distance < best) {
        best = distance;
        nearest = scan.index;
      }
    }
  }
  return nearest;
}
