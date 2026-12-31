(function () {
  const App = (window.ExpenseApp = window.ExpenseApp || {});

  const MAX_DIM = 1400;
  const THUMB_DIM = 220;
  const JPEG_QUALITY = 0.78;

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode image file'));
      img.src = src;
    });
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  function resizeToCanvas(img, maxDim, quality) {
    let { width, height } = img;
    if (width > maxDim || height > maxDim) {
      if (width >= height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  }

  async function processReceiptFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      throw new Error('Please choose an image file (JPG, PNG, WebP, HEIC).');
    }
    const rawUrl = await fileToDataUrl(file);
    const img = await loadImage(rawUrl);
    const dataUrl = resizeToCanvas(img, MAX_DIM, JPEG_QUALITY);
    const thumbUrl = resizeToCanvas(img, THUMB_DIM, 0.7);
    const approxBytes = Math.round((dataUrl.length * 3) / 4);

    return {
      id: App.uid('rcpt'),
      mimeType: 'image/jpeg',
      dataUrl,
      thumbUrl,
      size: approxBytes,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
  }

  async function createThumbFromDataUrl(dataUrl) {
    try {
      const img = await loadImage(dataUrl);
      return resizeToCanvas(img, THUMB_DIM, 0.7);
    } catch (_) {
      return dataUrl;
    }
  }

  // ---------- Lightbox Viewer ----------
  const lb = {
    items: [],
    index: 0,
    title: 'Receipt Photo'
  };

  function renderLightbox() {
    const modal = document.getElementById('modal-receipt');
    const img = document.getElementById('lightbox-img');
    const titleEl = document.getElementById('lightbox-title');
    const dl = document.getElementById('lightbox-download');
    const nav = document.getElementById('lightbox-nav');
    const counter = document.getElementById('lightbox-counter');

    const current = lb.items[lb.index];
    if (!current) return;

    img.classList.remove('zoomed');
    img.src = current.dataUrl || current.thumbUrl || '';
    titleEl.textContent = lb.title;
    dl.href = img.src;
    dl.download = `receipt-${current.id || lb.index + 1}.jpg`;

    if (lb.items.length > 1) {
      nav.classList.remove('hidden');
      counter.textContent = `${lb.index + 1} / ${lb.items.length}`;
    } else {
      nav.classList.add('hidden');
    }
    modal.classList.remove('hidden');
  }

  async function openLightboxByIds(receiptIds, startIndex = 0, title = 'Receipt Photo') {
    const loaded = [];
    for (const id of receiptIds || []) {
      const rec = await App.DB.getOne('receipts', id);
      if (rec && rec.dataUrl) loaded.push(rec);
    }
    if (!loaded.length) return;
    lb.items = loaded;
    lb.index = Math.max(0, Math.min(startIndex, loaded.length - 1));
    lb.title = title;
    renderLightbox();
  }

  function openLightboxItems(items, startIndex = 0, title = 'Receipt Photo') {
    if (!items || !items.length) return;
    lb.items = items;
    lb.index = Math.max(0, Math.min(startIndex, items.length - 1));
    lb.title = title;
    renderLightbox();
  }

  function bindLightboxControls() {
    const img = document.getElementById('lightbox-img');
    const zoomBtn = document.getElementById('lightbox-zoom');
    const prevBtn = document.getElementById('lightbox-prev');
    const nextBtn = document.getElementById('lightbox-next');

    const toggleZoom = () => img.classList.toggle('zoomed');
    if (img) img.addEventListener('click', toggleZoom);
    if (zoomBtn) zoomBtn.addEventListener('click', toggleZoom);
    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        if (!lb.items.length) return;
        lb.index = (lb.index - 1 + lb.items.length) % lb.items.length;
        renderLightbox();
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        if (!lb.items.length) return;
        lb.index = (lb.index + 1) % lb.items.length;
        renderLightbox();
      });
    }
  }

  App.Receipts = {
    processReceiptFile,
    createThumbFromDataUrl,
    openLightboxByIds,
    openLightboxItems,
    bindLightboxControls
  };
})();
