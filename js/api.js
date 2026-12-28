(function () {
  var config = window.APP_CONFIG || {};
  var base = (config.apiBaseUrl || '').replace(/\/+$/, '');
  var user = null;
  var refreshActive = null;

  function endpoint(path) { return base + path; }

  function request(path, options) {
    var opts = options || {};
    opts.credentials = 'same-origin';
    opts.headers = opts.headers || {};
    opts.headers.Accept = 'application/json';
    return fetch(endpoint(path), opts).catch(function () {
      var error = new Error('Connection interrupted. Check your internet and try again.');
      error.code = 'NETWORK_ERROR';
      throw error;
    }).then(function (response) {
      if (response.status === 204) return null;
      return response.text().then(function (body) {
        var data = null;
        if (body) {
          try { data = JSON.parse(body); } catch (e) { data = null; }
        }
        if (!response.ok) {
          throw new Error(data && data.error ? data.error : 'Request failed (' + response.status + ').');
        }
        if (body && !data) throw new Error('The server returned an invalid response.');
        return data;
      });
    });
  }

  function jsonOptions(method, value) {
    return {
      method: method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value)
    };
  }

  window.API = {
    init: function () {
      if (window.location.protocol === 'file:') {
        return Promise.reject(new Error('Open the deployed app address to sign in with your employee account.'));
      }
      return request('/api/auth/status').then(function (result) {
        user = result.user || null;
        return result;
      });
    },
    getUser: function () { return user; },
    login: function (employeeId, password) {
      return request('/api/auth/login', jsonOptions('POST', { employeeId: employeeId, password: password })).then(function (result) {
        user = result.user;
        return user;
      });
    },
    bootstrap: function (data) {
      return request('/api/auth/bootstrap', jsonOptions('POST', data)).then(function (result) {
        user = result.user;
        return user;
      });
    },
    signOut: function () {
      return request('/api/auth/logout', { method: 'POST' }).then(function () {
        user = null;
        window.location.reload();
      });
    },
    subscribe: function (onRows, onError) {
      var stopped = false, loading = false;
      var pending = false;
      var refreshMs = Math.max(10000, Number(config.refreshMs) || 30000);
      function refresh() {
        if (stopped) return;
        if (loading) { pending = true; return; }
        loading = true;
        pending = false;
        request('/api/entries').then(function (result) {
          if (!Array.isArray(result.entries)) throw new Error('The server returned an invalid entries list.');
          if (!stopped) onRows(result.entries);
        }).catch(function (error) {
          if (!stopped && onError) onError(error);
        }).then(function () {
          loading = false;
          if (pending && !stopped) refresh();
        });
      }
      refresh();
      refreshActive = refresh;
      var timer = window.setInterval(refresh, refreshMs);
      return function () {
        stopped = true;
        if (refreshActive === refresh) refreshActive = null;
        window.clearInterval(timer);
      };
    },
    refresh: function () { if (refreshActive) refreshActive(); },
    add: function (record) {
      return request('/api/entries', jsonOptions('POST', record)).then(function (result) {
        window.API.refresh();
        return result.id;
      });
    },
    replace: function (id, record) {
      return request('/api/entries/' + encodeURIComponent(id) + '/replace', jsonOptions('POST', record)).then(function (result) {
        window.API.refresh();
        return result.id;
      });
    },
    replace: function (id, record) {
      return request('/api/entries/' + encodeURIComponent(id) + '/replace', jsonOptions('POST', record)).then(function (result) {
        window.API.refresh();
        return result.id;
      });
    },
    update: function (id, patch) {
      return request('/api/entries/' + encodeURIComponent(id), jsonOptions('PATCH', patch)).then(function (result) {
        window.API.refresh();
        return result;
      });
    },
    addCorrection: function (id, note) {
      return request('/api/entries/' + encodeURIComponent(id) + '/corrections', jsonOptions('POST', { note: note })).then(function (result) {
        window.API.refresh();
        return result;
      });
    },
    remove: function (id) {
      return request('/api/entries/' + encodeURIComponent(id), { method: 'DELETE' }).then(function (result) {
        window.API.refresh();
        return result;
      });
    },
    createUser: function (data) {
      return request('/api/users', jsonOptions('POST', data));
    },
    resetUserPassword: function (employeeId, password) {
      return request('/api/users/' + encodeURIComponent(employeeId), jsonOptions('PATCH', { password: password }));
    },
    uploadPhoto: function (blob) {
      var body = new FormData();
      body.append('photo', blob, 'photo.jpg');
      return request('/api/photos', { method: 'POST', body: body }).then(function (result) {
        if (!result || !result.id) throw new Error('The server did not confirm the photo upload.');
        return result.id;
      });
    },
    photoUrl: function (id) {
      return endpoint('/api/photos/' + encodeURIComponent(id));
    }
  };
})();
