import { describe, expect, it } from 'vitest';
import { defaultHelpArticle, helpArticles, helpCategories, searchHelp } from './content';

describe('帮助文档', () => {
  it('每篇文章都有唯一地址，并出现在九类目录中', () => {
    expect(defaultHelpArticle.id).toBe('project-center');
    expect(new Set(helpArticles.map(a => a.id)).size).toBe(helpArticles.length);
    expect(new Set(helpArticles.map(a => a.category))).toEqual(new Set(helpCategories));
    expect(helpCategories).toHaveLength(9);
    for (const article of helpArticles) {
      expect(article.id).toMatch(/^[a-z0-9-]+$/);
      expect(article.sections.length).toBeGreaterThanOrEqual(2);
      expect(new Set(article.sections.map(s => s.title)).size).toBe(article.sections.length);
      for (const section of article.sections) expect(section.paragraphs?.length || section.steps?.length).toBeTruthy();
    }
  });
  it('正文能检索到操作、异常提示和能力边界', () => {
    for (const query of ['撤销尺寸变更', '固定复测', '测试连接', '重新检测', '插损 串扰', '制造签核', '模型校准通过', '功率矩阵', '通光测试', '回标']) {
      expect(searchHelp(query).length, query).toBeGreaterThan(0);
    }
    expect(searchHelp(' MZI ')).toEqual(searchHelp('mzi'));
    expect(searchHelp('')).toEqual(helpArticles);
    expect(searchHelp('不存在的示意性关键词')).toHaveLength(0);
  });
  it('只链接工程中心和可直接打开的工作台入口', () => {
    for (const article of helpArticles) for (const section of article.sections) {
      for (const link of section.links ?? []) expect(['/', '/device/new', '/chip/draft-benes']).toContain(link.href);
    }
  });
});
