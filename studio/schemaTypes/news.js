export default {
  name: 'news',
  title: '뉴스',
  type: 'document',
  fields: [
    { name: 'title', title: '제목', type: 'string', validation: Rule => Rule.required() },
    { name: 'date', title: '날짜', type: 'date', validation: Rule => Rule.required() },
    { name: 'body', title: '본문', type: 'text' }
  ],
  orderings: [
    { title: '날짜', name: 'dateDesc', by: [{ field: 'date', direction: 'desc' }] }
  ],
  preview: { select: { title: 'title', subtitle: 'date' } }
}
