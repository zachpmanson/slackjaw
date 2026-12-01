import { escapeForSlack } from './relay.js';

export type TextObject = { type: string; text?: string };

type RichTextElement = {
  type: string;
  text?: string;
  url?: string;
  user_id?: string;
  channel_id?: string;
  usergroup_id?: string;
  range?: string;
  name?: string;
  fallback?: string;
  value?: string;
  style?: { bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean } | string;
  indent?: number;
  elements?: RichTextElement[];
};

export type SlackBlock = {
  type: string;
  text?: TextObject | string;
  fields?: TextObject[];
  accessory?: BlockElement;
  elements?: (BlockElement | RichTextElement)[];
  title?: TextObject;
  alt_text?: string;
  image_url?: string;
};

type BlockElement = { type: string; text?: TextObject | string; url?: string; alt_text?: string };

export type SlackAttachment = {
  fallback?: string;
  pretext?: string;
  author_name?: string;
  author_link?: string;
  title?: string;
  title_link?: string;
  text?: string;
  fields?: { title?: string; value?: string }[];
  blocks?: SlackBlock[];
};

export type SlackMessageContent = {
  text?: string;
  blocks?: SlackBlock[];
  attachments?: SlackAttachment[];
};

const lines = (parts: (string | undefined)[]): string =>
  parts.filter((part): part is string => !!part?.trim()).join('\n');

const link = (url: string | undefined, label: string): string => (url ? `<${url}|${label}>` : label);

const textOf = (object: TextObject | string | undefined): string | undefined => {
  if (object === undefined || typeof object === 'string') {
    return object;
  }
  return object.type === 'plain_text' ? escapeForSlack(object.text ?? '') : object.text;
};

const renderLinkElement = (element: BlockElement): string | undefined => {
  if (element.type !== 'button' || !element.url) {
    return undefined;
  }
  return link(element.url, textOf(element.text) ?? element.url);
};

const styled = (text: string, style: RichTextElement['style']): string => {
  if (!style || typeof style === 'string' || !text.trim()) {
    return text;
  }
  const markers = [style.code && '`', style.bold && '*', style.italic && '_', style.strike && '~'].filter(
    (marker): marker is string => !!marker,
  );
  return markers.reduce((wrapped, marker) => `${marker}${wrapped}${marker}`, text);
};

const renderInline = (element: RichTextElement): string => {
  switch (element.type) {
    case 'text':
      return styled(escapeForSlack(element.text ?? ''), element.style);
    case 'link':
      return styled(element.text ? link(element.url, escapeForSlack(element.text)) : `<${element.url}>`, element.style);
    case 'user':
      return `<@${element.user_id}>`;
    case 'channel':
      return `<#${element.channel_id}>`;
    case 'usergroup':
      return `<!subteam^${element.usergroup_id}>`;
    case 'broadcast':
      return `<!${element.range}>`;
    case 'emoji':
      return `:${element.name}:`;
    case 'date':
      return escapeForSlack(element.fallback ?? '');
    case 'color':
      return element.value ?? '';
    default:
      return escapeForSlack(element.text ?? '');
  }
};

const renderInlines = (elements: RichTextElement[] = []): string =>
  elements.map(renderInline).join('').replace(/\n+$/, '');

const renderRichTextPart = (part: RichTextElement): string => {
  switch (part.type) {
    case 'rich_text_list': {
      const indent = '    '.repeat(part.indent ?? 0);
      return (part.elements ?? [])
        .map((item, index) => {
          const bullet = part.style === 'ordered' ? `${index + 1}.` : '•';
          return `${indent}${bullet} ${renderInlines(item.elements)}`;
        })
        .join('\n');
    }
    case 'rich_text_preformatted':
      return `\`\`\`\n${(part.elements ?? []).map((element) => escapeForSlack(element.text ?? element.url ?? '')).join('')}\n\`\`\``;
    case 'rich_text_quote':
      return renderInlines(part.elements)
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
    default:
      return renderInlines(part.elements);
  }
};

const renderBlock = (block: SlackBlock): string | undefined => {
  switch (block.type) {
    case 'section':
      return lines([
        textOf(block.text),
        ...(block.fields ?? []).map(textOf),
        block.accessory && renderLinkElement(block.accessory),
      ]);
    case 'header':
    case 'markdown':
      return typeof block.text === 'string' ? escapeForSlack(block.text) : textOf(block.text);
    case 'context':
      return (block.elements ?? [])
        .filter((element) => element.type === 'mrkdwn' || element.type === 'plain_text')
        .map((element) => textOf(element as TextObject))
        .join(' ');
    case 'actions':
      return (block.elements ?? [])
        .map((element) => renderLinkElement(element as BlockElement))
        .filter((rendered) => rendered !== undefined)
        .join(' · ');
    case 'image': {
      const label = textOf(block.title) || escapeForSlack(block.alt_text || 'image');
      return link(block.image_url, label);
    }
    case 'rich_text':
      return lines(((block.elements ?? []) as RichTextElement[]).map(renderRichTextPart));
    default:
      return undefined;
  }
};

export const renderBlocks = (blocks: SlackBlock[] = []): string => lines(blocks.map(renderBlock));

export const renderAttachment = (attachment: SlackAttachment): string => {
  if (attachment.blocks?.length) {
    const rendered = renderBlocks(attachment.blocks);
    if (rendered) {
      return rendered;
    }
  }
  const content = lines([
    attachment.pretext,
    attachment.author_name && link(attachment.author_link, escapeForSlack(attachment.author_name)),
    attachment.title && link(attachment.title_link, escapeForSlack(attachment.title)),
    attachment.text,
    ...(attachment.fields ?? []).map(({ title, value }) =>
      title && value ? `${escapeForSlack(title)}: ${value}` : title ? escapeForSlack(title) : value,
    ),
  ]);
  return content || escapeForSlack(attachment.fallback ?? '');
};

const mainText = (message: SlackMessageContent): string | undefined => {
  const blocks = renderBlocks(message.blocks);
  if (message.blocks?.some((block) => block.type !== 'rich_text')) {
    return blocks || message.text;
  }
  if (message.attachments?.some((attachment) => attachment.fallback && attachment.fallback === message.text)) {
    return blocks;
  }
  return message.text?.trim() ? message.text : blocks;
};

export const slackMessageText = (message: SlackMessageContent): string =>
  lines([mainText(message), ...(message.attachments ?? []).map(renderAttachment)]);
