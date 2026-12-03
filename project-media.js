export function projectMedia(state, projectId) {
  const shotIds = new Set(state.shots.filter(shot => shot.projectId === projectId).map(shot => shot.id));
  const taskIds = new Set(state.tasks.filter(task => shotIds.has(task.shotId)).map(task => task.id));
  return [
    ...state.assets.filter(asset => asset.projectId === projectId),
    ...state.results.filter(result => shotIds.has(result.shotId) || taskIds.has(result.taskId)),
  ].filter(item => ['image', 'video'].includes(item.kind));
}

export function numberMedia(project, media) {
  if (!project || !['image', 'video'].includes(media.kind)) return;
  const counts = project.mediaNumbers ??= { image: 0, video: 0 };
  media.mediaNumber = ++counts[media.kind];
}

export function migrateMediaNumbers(state) {
  for (const project of state.projects) {
    const records = projectMedia(state, project.id);
    const counts = project.mediaNumbers ??= { image: 0, video: 0 };
    for (const record of records) {
      if (Number.isSafeInteger(record.mediaNumber)) counts[record.kind] = Math.max(counts[record.kind], record.mediaNumber);
    }
    records.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id));
    for (const record of records) if (!Number.isSafeInteger(record.mediaNumber)) numberMedia(project, record);
  }
}

export function taskImageIds(task) {
  if (task.kind === 'image') return task.referenceImageIds || [];
  const media = task.params?.videoMedia || task.params?.kyyMedia || {};
  if (media.firstImageId || media.lastImageId) return [media.firstImageId, media.lastImageId].filter(Boolean);
  return media.referenceImageIds || [task.inputImageId].filter(Boolean);
}

export function providerPrompt(task, lookup) {
  if (!task.fixedMentions) return task.prompt;
  const references = taskImageIds(task).map(lookup);
  const positions = new Map();
  references.forEach((record, index) => {
    if (!record) return;
    const label = Number.isSafeInteger(record.mediaNumber) ? '图' + record.mediaNumber : '外部图' + (index + 1);
    positions.set(label, index + 1);
  });
  return task.prompt.replace(/(?<![\w@])@((?:外部)?图[1-9]\d*)/g, (token, label) => {
    if (!positions.has(label)) throw Object.assign(new Error(token + ' 不在本次参考图中，请重新选择'), { status: 400 });
    return '@图' + positions.get(label);
  });
}
