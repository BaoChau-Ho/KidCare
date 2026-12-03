FROM node:24-alpine AS build
# Bản build cho nginx gọi backend thật qua đường dẫn tương đối /api (nginx chuyển tiếp tới backend).
# .dockerignore loại mọi file .env nên giá trị nằm ở đây; đổi bằng --build-arg khi cần.
ARG VITE_USE_MOCK=false
ARG VITE_API_URL=/api
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
# Địa chỉ backend mà nginx chuyển /api/ tới. Mặc định là backend chạy trên máy host (cổng 3000);
# docker-compose.prod.yml đặt BACKEND_HOST=backend để đi qua mạng nội bộ của Compose.
ENV BACKEND_HOST=host.docker.internal
# Ảnh nginx thay ${BACKEND_HOST} trong file template rồi ghi ra /etc/nginx/conf.d/default.conf khi khởi động.
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
