// Profile slugs of teachers no longer on the public site. Their URLs redirect to
// the teachers directory (see next.config.ts) so old links keep working. Only
// public slugs belong here; academy records stay in the dashboard database.
export const retiredTeacherIds = ['ahmed-yasser', 'gehad-ragab', 'yossef-abd-eltwab'] as const;
