(function () {
  'use strict';

  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* 1. Shared navbar active state */
  var path = window.location.pathname.split('/').pop() || 'index.html';
  var navLinks = document.querySelectorAll('.nav .links a, .foot nav a');
  navLinks.forEach(function (a) {
    var href = a.getAttribute('href') || '';
    var target = href.split('#')[0] || 'index.html';
    if (target === path) {
      a.classList.add('active');
      a.setAttribute('aria-current', 'page');
    }
  });

  /* 2. Mobile navigation toggle */
  var toggle = document.querySelector('.nav-toggle');
  var menu = document.querySelector('.nav .links');
  if (toggle && menu) {
    toggle.addEventListener('click', function () {
      var open = menu.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(open));
    });
    menu.querySelectorAll('a').forEach(function (link) {
      link.addEventListener('click', function () {
        menu.classList.remove('open');
        toggle.setAttribute('aria-expanded', 'false');
      });
    });
  }

  /* 3. Smooth scrolling for in-page anchor links */
  document.querySelectorAll('a[href^="#"]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      var id = a.getAttribute('href').slice(1);
      var target = id === 'top' ? document.body : document.getElementById(id);
      if (target) {
        e.preventDefault();
        target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      }
    });
  });

  /* 4. FAQ accordion logic (optional single-open group via [data-accordion="single"]) */
  document.querySelectorAll('.faq[data-accordion="single"]').forEach(function (group) {
    var items = group.querySelectorAll('details');
    items.forEach(function (item) {
      item.addEventListener('toggle', function () {
        if (item.open) {
          items.forEach(function (other) {
            if (other !== item && other.open) {
              other.open = false;
            }
          });
        }
      });
    });
  });
})();
