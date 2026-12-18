const paths = {
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M5 14v5h14v-5"/>',
  download: '<path d="M12 4v12m-4-4 4 4 4-4M5 17v3h14v-3"/>',
  trend: '<path d="M4 18h16M5 14l4-4 3 2 6-7"/>',
  thermometer: '<path d="M9 13.5V5a3 3 0 0 1 6 0v8.5a5 5 0 1 1-6 0ZM12 8v8"/><circle cx="12" cy="17" r="1"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 3v3m6-3v3m-6 12v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/>',
  database: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
  table: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 10h16m-16 4h16M10 5v14"/>',
};
for (const element of document.querySelectorAll('[data-icon]')) {
  element.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + paths[element.dataset.icon] + '</svg>';
}
