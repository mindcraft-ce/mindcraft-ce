// Where one place is from another, in the words a player would use.

/** "12 blocks north-east", the way a player would say it. 8-way compass, no coordinates. */
export function whereFrom(here, to) {
    const dx = to.x - here.x, dz = to.z - here.z;
    const distance = Math.hypot(dx, to.y - here.y, dz);
    if (distance < 1.5) return 'right here';
    const names = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east'];
    const index = ((Math.round(Math.atan2(-dx, dz) / (Math.PI / 4)) % 8) + 8) % 8;
    const flat = Math.hypot(dx, dz);
    const direction = flat < 1.5 ? (to.y > here.y ? 'above' : 'below') : names[index];
    return `${Math.round(distance)} blocks ${direction}`;
}
