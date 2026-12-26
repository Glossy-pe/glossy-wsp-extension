# Glossy - WhatsApp Order Linker

Extensión ligera de Chrome (Manifest V3) para vincular chats de **WhatsApp Web** con órdenes de **Glossy** (`/manager/orders/:id`) y abrirlas en 1 clic.

## Instalación en Chrome (30 segundos)

1. Abre Chrome y ve a `chrome://extensions/`.
2. Activa **Modo de desarrollador** (esquina superior derecha).
3. Haz clic en **Cargar descomprimida** (*Load unpacked*).
4. Selecciona la carpeta:
   `apps/glossy-wsp-extension`
5. Abre o recarga [https://web.whatsapp.com](https://web.whatsapp.com).

## Cómo usarla

- **Vincular una orden:** abre el chat del cliente en WhatsApp Web y haz clic en el botón flotante **🔗 Vincular orden** (arriba a la derecha del chat).
  - Si ya tienes abierta la orden en otra pestaña de Chrome (ej. `http://172.16.239.129:4200/manager/orders/2076`), aparecerá un botón de **1 clic (`⚡ Vincular Orden #2076`)** sin copiar ni pegar nada.
  - También puedes escribir solo el número (`2076`) o pegar la URL completa.
- **Abrir la orden:** cada vez que vuelvas a ese chat verás el botón **`Orden #2076 ↗`**. Al hacer clic, te lleva directo a esa pestaña (reutilizando tu pestaña de Glossy si está abierta).
- **Configuración:** haz clic en el ícono de la extensión en Chrome para cambiar la URL base (por defecto `http://172.16.239.129:4200`), activar/desactivar la reutilización de pestaña o buscar entre todos tus clientes vinculados.
