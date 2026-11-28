const PROJECT_ID = 'xrtgizup'
const DATASET = 'production'
const API = `https://${PROJECT_ID}.api.sanity.io/v2021-10-21/data/query/${DATASET}`

async function query(groq, params = {}) {
  const url = new URL(API)
  url.searchParams.set('query', groq)
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(`$${key}`, JSON.stringify(value))
  }
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const data = await res.json()
    return data.result
  } catch {
    return null
  }
}

export function programs() {
  return query(`*[_type == "program"]|order(_createdAt asc){
    name,
    englishName,
    "slug": slug.current,
    description,
    "photo": photo.asset->url
  }`)
}

export function programBySlug(slug) {
  return query(`*[_type == "program" && slug.current == $slug][0]{
    name,
    englishName,
    "slug": slug.current,
    description,
    "photo": photo.asset->url
  }`, { slug })
}

export function newsList() {
  return query(`*[_type == "news"]|order(date desc){
    title,
    date,
    body
  }`)
}
