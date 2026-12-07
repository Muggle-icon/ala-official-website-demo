import { examples } from '../archive-examples.js?v=3fbd185846';
import { publicationDateParts } from '../press-date.js?v=9addfa8544';

const categories = new Map([
  ['medios', 'En medios'],
  ['comunicados', 'Comunicados'],
  ['empresa', 'Empresa'],
  ['producto', 'Producto'],
  ['guias', 'Guías'],
]);
const params = new URLSearchParams(location.search);
const article = examples.find(example => example.id === params.get('id'));
const archive = new URL('../', location.href);
archive.hash = article ? 'nota-' + article.id : 'archivo';
document.querySelector('#press-article-return').href = archive.href;

if (article) {
  document.title = article.title + ' | ALA Préstamos México';
  document.querySelector('meta[name="description"]').content = article.summary;
  document.querySelector('#press-article-topic').textContent = categories.get(article.topic);
  const time = document.querySelector('#press-article-date');
  time.dateTime = article.date;
  const { dayMonth, year } = publicationDateParts(article.date);
  time.textContent = `${dayMonth} ${year}`;
  document.querySelector('#press-article-title').textContent = article.title;
  document.querySelector('#press-article-deck').textContent = article.summary;
  const copy = document.querySelector('#press-article-copy');
  if (!article.image) {
    const placeholder = document.createElement('div');
    placeholder.className = 'press-article-placeholder';
    const logo = new Image();
    logo.src = '../../public/assets/ala-logo.png';
    logo.alt = '';
    placeholder.append(logo);
    copy.before(placeholder);
  }
  if (article.image) {
    const photo = new Image(720, 360);
    photo.className = 'press-article-image';
    photo.alt = '';
    photo.decoding = 'async';
    photo.addEventListener('error', () => photo.remove(), { once: true });
    photo.src = '../../public/assets/news/' + article.image;
    copy.before(photo);
  }
  for (const text of article.body) {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    copy.append(paragraph);
  }
  document.querySelector('#press-article').hidden = false;
} else {
  document.title = 'Publicación no encontrada | ALA Préstamos México';
  document.querySelector('#press-article-empty').hidden = false;
}
