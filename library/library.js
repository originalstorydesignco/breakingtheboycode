// Breaking the Boy Code Library
// Reads data.json (written by scripts/sync-library.mjs from Notion) and renders the poster grid.

(function () {
	var grid = document.getElementById('library-grid');
	var countEl = document.getElementById('library-count');
	var emptyEl = document.getElementById('library-empty');
	var typeButtons = document.querySelectorAll('.library-types button');
	var ratingSel = document.getElementById('filter-rating');
	var yearSel = document.getElementById('filter-year');
	var consumedSel = document.getElementById('filter-consumed');
	var sortSel = document.getElementById('filter-sort');
	var curatedEl = document.getElementById('library-curated');

	// Where each type's hand-picked list lives
	var CURATED = {
		'Film': '../films/',
		'Short Film': '../films/',
		'Show': '../films/',
		'Book': '../books/',
		'Nonfiction': 'https://nextgenmen.ca/library'
	};

	var TYPE_ORDER = ['Film', 'Short Film', 'Show', 'Book', 'Nonfiction'];
	var items = [];
	var state = { type: '', rating: '', year: '', consumed: '', sort: 'rating' };

	// Filters live in the URL so a filtered view can be shared, e.g. ?type=Book&rating=4
	function readURL() {
		var params = new URLSearchParams(location.search);
		Object.keys(state).forEach(function (key) {
			if (params.has(key)) state[key] = params.get(key);
		});
		if (state.type === 'Fiction' || state.type === 'Books') state.type = 'Book'; // keep old shared links working
	}

	function writeURL() {
		var params = new URLSearchParams();
		Object.keys(state).forEach(function (key) {
			if (state[key] && !(key === 'sort' && state[key] === 'rating')) params.set(key, state[key]);
		});
		var qs = params.toString();
		history.replaceState(null, '', qs ? '?' + qs : location.pathname);
	}

	function fillSelect(select, values) {
		values.forEach(function (v) {
			var opt = document.createElement('option');
			opt.value = v;
			opt.textContent = v;
			select.appendChild(opt);
		});
	}

	function uniqueDesc(key) {
		var seen = {};
		items.forEach(function (i) { if (i[key]) seen[i[key]] = true; });
		return Object.keys(seen).map(Number).sort(function (a, b) { return b - a; });
	}

	function stars(n) {
		return n ? new Array(n + 1).join('★') : '';
	}

	function compare(a, b) {
		switch (state.sort) {
			case 'recent':
				return (b.consumed || '').localeCompare(a.consumed || '') || a.title.localeCompare(b.title);
			case 'year':
				return (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title);
			case 'title':
				return a.title.localeCompare(b.title);
			default:
				return (b.rating || 0) - (a.rating || 0) ||
					TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) ||
					a.title.localeCompare(b.title);
		}
	}

	function render() {
		var shown = items.filter(function (i) {
			return (!state.type || i.type === state.type) &&
				(!state.rating || i.rating === Number(state.rating)) &&
				(!state.year || i.year === Number(state.year)) &&
				(!state.consumed || i.consumedYear === Number(state.consumed));
		}).sort(compare);

		grid.innerHTML = '';
		var frag = document.createDocumentFragment();

		shown.forEach(function (i) {
			var item = document.createElement('article');
			item.className = 'library-item';
			item.tabIndex = 0;

			if (i.cover) {
				var img = document.createElement('img');
				img.src = i.cover;
				img.alt = i.title;
				img.loading = 'lazy';
				img.onerror = function () { img.remove(); item.insertBefore(fallback(i.title), item.firstChild); };
				item.appendChild(img);
			} else {
				item.appendChild(fallback(i.title));
			}

			var info = document.createElement('div');
			info.className = 'library-info';
			info.innerHTML =
				'<div class="library-title"></div>' +
				'<div class="library-meta"></div>' +
				'<div class="library-stars" aria-label="' + (i.rating || 0) + ' out of 5 stars"></div>';
			info.children[0].textContent = i.title;
			info.children[1].textContent = [i.type, i.year].filter(Boolean).join(' · ');
			info.children[2].textContent = stars(i.rating);
			item.appendChild(info);

			frag.appendChild(item);
		});

		grid.appendChild(frag);
		emptyEl.hidden = shown.length > 0;
		countEl.textContent = shown.length + (shown.length === 1 ? ' title' : ' titles');
	}

	function fallback(title) {
		var div = document.createElement('div');
		div.className = 'library-fallback';
		div.textContent = title;
		return div;
	}

	function syncControls() {
		typeButtons.forEach(function (b) {
			b.setAttribute('aria-pressed', String(b.dataset.type === state.type));
		});
		ratingSel.value = state.rating;
		yearSel.value = state.year;
		consumedSel.value = state.consumed;
		sortSel.value = state.sort;
		var curated = CURATED[state.type];
		curatedEl.hidden = !curated;
		if (curated) curatedEl.href = curated;
		// Nonfiction's list is on the Next Gen Men site, so it opens in a new tab
		curatedEl.target = state.type === 'Nonfiction' ? '_blank' : '';
		curatedEl.rel = state.type === 'Nonfiction' ? 'noopener' : '';
	}

	function update() {
		writeURL();
		syncControls();
		render();
	}

	typeButtons.forEach(function (b) {
		b.addEventListener('click', function () { state.type = b.dataset.type; update(); });
	});
	ratingSel.addEventListener('change', function () { state.rating = ratingSel.value; update(); });
	yearSel.addEventListener('change', function () { state.year = yearSel.value; update(); });
	consumedSel.addEventListener('change', function () { state.consumed = consumedSel.value; update(); });
	sortSel.addEventListener('change', function () { state.sort = sortSel.value; update(); });

	fetch('data.json', { cache: 'no-cache' })
		.then(function (r) { return r.json(); })
		.then(function (data) {
			items = (data.items || []).map(function (i) {
				if (i.type === 'Series' || i.type === 'Shows') i.type = 'Show'; // older names
				if (i.type === 'Fiction' || i.type === 'Books') i.type = 'Book'; // Notion tag is Books, once Fiction
				return i;
			});
			fillSelect(yearSel, uniqueDesc('year'));
			fillSelect(consumedSel, uniqueDesc('consumedYear'));
			readURL();
			syncControls();
			render();
		})
		.catch(function () {
			emptyEl.textContent = 'The library couldn’t load. Try refreshing.';
			emptyEl.hidden = false;
		});
})();
