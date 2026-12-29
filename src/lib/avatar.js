// Photos used on the front page. They are illustrative pictures of the kinds of work found on the site,
// not members, and the page says so. Files live in public/img/people (a full portrait and a small square face for round avatars).
const LOOKS = {
  'customer-service': { tag: 'Customer service', alt: 'Smiling customer service worker wearing a headset' },
  delivery:           { tag: 'Delivery', alt: 'Smiling delivery worker holding a parcel' },
  teacher:            { tag: 'Teacher', alt: 'Smiling teacher holding books in front of a blackboard' },
  mechanic:           { tag: 'Mechanic', alt: 'Smiling mechanic in blue overalls holding a spanner' },
  cleaning:           { tag: 'Cleaning', alt: 'Smiling cleaner in uniform and yellow gloves' },
  chef:               { tag: 'Chef', alt: 'Smiling chef in whites' },
  office:             { tag: 'Office administration', alt: 'Smiling office professional holding a folder' },
  construction:       { tag: 'Construction', alt: 'Smiling site worker in a hard hat and safety vest holding plans' },
  doctor:             { tag: 'Health care', alt: 'Smiling health worker in a white coat with a stethoscope' },
  business:           { tag: 'Business', alt: 'Smiling businessman in a suit' }
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// Full portrait, for the tall tiles. Sizes are given so the page does not jump while pictures load.
function person(key) {
  const l = LOOKS[key];
  return `<img src="/img/people/${key}.jpg" width="300" height="509" alt="${esc(l.alt)}" loading="lazy" decoding="async">`;
}
// Small round face, for the overlapping avatars. Decorative, so no alt text.
function face(key) {
  return `<img src="/img/people/${key}-sq.jpg" width="128" height="128" alt="" loading="lazy" decoding="async">`;
}

module.exports = { LOOKS, person, face };
