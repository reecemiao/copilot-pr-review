// Finds pull requests by their numbers in a text. The extension and a page in a tab both need this.
import type { Source } from '../src/messages.ts';

/** Finds numbers such as #41, but not in an address. */
export function findMentions(text: string): number[] {
  return [...withoutLinks(text).matchAll(mention)].map(([, number]) => Number(number));
}

/** Makes links out of the numbers. GitHub does that only in comments, and not on a page of the docs. */
export function linkMentions(text: string, sources: Source[]): string {
  return withoutLinks(text).replace(mention, (all, number) => {
    const source = sources.find(source => source.number === Number(number));
    return source ? `[${all}](${source.url})` : all;
  });
}

const mention = /(?<![\w#&/])#(\d+)\b/g;

/** Turns links such as [#41](https://…) back into numbers. */
export function withoutLinks(text: string): string {
  return text.replace(/\[(#\d+)\]\([^)]*\)/g, '$1');
}
