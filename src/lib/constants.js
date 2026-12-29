// Shared lists used by the forms, the filters and the database setup.
module.exports = {
  PROVINCES: ['Lusaka', 'Copperbelt', 'Central', 'Southern', 'Eastern', 'Northern', 'Luapula', 'Muchinga', 'North-Western', 'Western'],
  CATEGORIES: ['Accounting & Finance', 'Admin & HR', 'Agriculture', 'Construction', 'Education', 'Health', 'Hospitality & Tourism', 'IT & Telecoms', 'Logistics & Transport', 'Mining & Engineering', 'Retail & Sales'],
  TRADES: ['Carpenter', 'Plumber', 'Welder', 'Electrician', 'Bricklayer', 'Painter', 'Tiler', 'Roofer', 'Mechanic', 'Tailor', 'Gardener', 'Cleaner', 'Driver', 'Other'],
  TRADE_AVAIL: ['Available now', 'Busy this week', 'Not taking work'],
  MAX_OPEN_INTROS: 3,
  PHOTO_MAX_BYTES: 3 * 1024 * 1024,
  JOB_TYPES: ['Full-time', 'Part-time', 'Contract', 'Internship'],
  APP_STATUSES: ['New', 'Shortlisted', 'Interview', 'Not selected', 'Hired'],
  STAGES: { looking: 'Looking for work', graduating: 'Graduating soon', graduated: 'Recently graduated', open: 'Employed, open to offers' },
  TEMPLATES: { classic: 'Classic', compact: 'Compact', two: 'Two column' },
  // Example prices. Change them here, then restart the site (new databases) or edit the plans table (existing ones).
  PLANS: [
    { name: 'Free', limit: 2, search: 'none', price: 0, note: 'For trying the site' },
    { name: 'Standard', limit: 10, search: 'limited', price: 400, note: 'For regular hiring' },
    { name: 'Premium', limit: null, search: 'full', price: 900, note: 'For many roles at once' }
  ],
  // Candidate packs: pay to unlock contact details and the CV of job seekers.
  CANDIDATE_PACKS: {
    five: { label: '5 profiles in one profession', price: 100, credits: 5, oneProfession: true, note: 'Unlock 5 profiles in the one profession you choose' },
    fifteen: { label: '15 profiles in one profession', price: 250, credits: 15, oneProfession: true, note: 'Unlock 15 profiles in the one profession you choose' }
  },
  CANDIDATE_PACK_DAYS: 30,
  FEATURE_PRICE: 150,
  FEATURE_DAYS: 7,
  BOOST_PRICE: 50,
  BOOST_DAYS: 14,
  CV_MAX_BYTES: 2 * 1024 * 1024,
  REPORT_REASONS: ['Asks for money or a fee', 'Looks fake or is not a real employer', 'Wrong or misleading details', 'Discriminates against applicants', 'Something else'],
  PAGE_SIZE: 15
};
