export type ParsedRule = {
  condition: string;
  commentText: string;
};

export const parseRule = (rule: string): ParsedRule | null => {
  let condition = '';
  let commentText = '';

  if (rule.includes('=>')) {
    const splitIndex = rule.indexOf('=>');
    condition = rule.substring(0, splitIndex).trim();
    commentText = rule.substring(splitIndex + 2).trim();
  } else if (rule.includes(':::')) {
    const splitIndex = rule.indexOf(':::');
    condition = rule.substring(0, splitIndex).trim();
    commentText = rule.substring(splitIndex + 3).trim();
  } else if (rule.includes('|')) {
    const splitIndex = rule.lastIndexOf('|');
    condition = rule.substring(0, splitIndex).trim();
    commentText = rule.substring(splitIndex + 1).trim();
  }

  if (!condition || !commentText) return null;
  return { condition, commentText };
};

export const formatCommentText = (
  rawText: string,
  authorName: string
): string =>
  rawText.replace(/\{\{author\}\}/g, authorName).replace(/\\n/g, '\n');

export const isFlairExcluded = (
  flairText: string | undefined,
  excludedFlairsConfig: string
): boolean => {
  if (!flairText || !excludedFlairsConfig) return false;

  const normalizedFlair = flairText.trim().toLowerCase();
  const excludedList = excludedFlairsConfig
    .split(',')
    .map((flair) => flair.trim().toLowerCase())
    .filter((flair) => flair.length > 0);

  return excludedList.includes(normalizedFlair);
};
