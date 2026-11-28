export default {
  name: 'program',
  title: '프로그램',
  type: 'document',
  fields: [
    { name: 'name', title: '이름', type: 'string', validation: Rule => Rule.required() },
    { name: 'englishName', title: '영어 이름', type: 'string' },
    {
      name: 'slug',
      title: '페이지 주소',
      type: 'slug',
      options: { source: 'englishName', maxLength: 96 },
      validation: Rule => Rule.required()
    },
    { name: 'photo', title: '사진', type: 'image', options: { hotspot: true } },
    { name: 'description', title: '설명', type: 'text' }
  ],
  preview: { select: { title: 'name', subtitle: 'englishName', media: 'photo' } }
}
