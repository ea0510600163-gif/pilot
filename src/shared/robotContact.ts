const tips: Readonly<Partial<Record<string, { x: number; y: number }>>> = {
  pointer: { x: 42, y: -2 },
  pen: { x: 41, y: 48 }
}

export function robotContact(pose: string) {
  const tip = Object.hasOwn(tips, pose) ? tips[pose] : undefined
  return tip ? { x: tip.x, y: tip.y } : undefined
}
