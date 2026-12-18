const tips: Readonly<Partial<Record<string, { x: number; y: number }>>> = {
  pointer: { x: -53, y: -36 },
  pen: { x: -52, y: 54 }
}

export function robotContact(pose: string) {
  const tip = Object.hasOwn(tips, pose) ? tips[pose] : undefined
  return tip ? { x: tip.x, y: tip.y } : undefined
}
