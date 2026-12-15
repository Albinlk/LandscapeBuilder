FROM nginx:1.27-alpine

# three.js is served from the image instead of jsDelivr (nginx.conf rewrites the import map), so
# the 3D engine loads from the local server. Same pinned release as index.html.
ADD https://registry.npmjs.org/three/-/three-0.169.0.tgz /tmp/three.tgz
RUN mkdir -p /usr/share/nginx/html/vendor/three/examples \
 && tar -xzf /tmp/three.tgz -C /tmp \
 && mv /tmp/package/build /usr/share/nginx/html/vendor/three/ \
 && mv /tmp/package/examples/jsm /usr/share/nginx/html/vendor/three/examples/ \
 && rm -rf /tmp/three.tgz /tmp/package

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html style.css /usr/share/nginx/html/
COPY js /usr/share/nginx/html/js
EXPOSE 80
