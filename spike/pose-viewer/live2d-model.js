// Sekai exports faces as constant parameter curves in motion3 files.
export function expressionParameters(motion) {
  return Object.fromEntries(motion.Curves
    .filter((curve) => curve.Target === 'Parameter')
    .map((curve) => [curve.Id, curve.Segments[1]]));
}

export function prepareLive2DSettings(source, character, url) {
  const settings = structuredClone(source);
  settings.url = url;
  // Load one standing pose; the other hundreds of clips remain available on disk.
  const idle = settings.FileReferences.Motions[character.idleMotion];
  if (!idle?.length) throw new Error(`Missing standing pose for ${character.name}`);
  settings.FileReferences.Motions = { Idle: idle };
  settings.Groups = [
    { Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeLOpen', 'ParamEyeROpen'] },
    { Target: 'Parameter', Name: 'LipSync', Ids: ['ParamMouthOpenY'] },
  ];
  return settings;
}
