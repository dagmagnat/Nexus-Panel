[**Русский**](README.md) · [English](README.en.md)

<p align="center"><img src="public/img/nexus-logo-512.png" alt="Nexus Panel" width="132"></p>

# Nexus Panel

Единая панель для узлов 3x-ui и Remnawave: клиенты, подписки, лимиты, трафик, маршрутизация, Telegram и резервные копии.

## Установка

```sh
curl -fsSL https://raw.githubusercontent.com/dagmagnat/Nexus-Panel/main/bootstrap.sh -o /tmp/nexus-bootstrap.sh && sudo bash /tmp/nexus-bootstrap.sh
```

Запускайте на своём сервере/роутере с необходимыми правами. Перед запуском изучите скачанный скрипт.

## Основные команды

```sh
agg
agg update
agg settings export /root/nexus-settings.nxsettings
agg clients export /root/nexus-clients.json
```

## Работа и ограничения

Нужен Linux/VPS с зависимостями установщика и доступом к управляемым панелям. Экспорт настроек и экспорт клиентов — отдельные операции; это не полная копия сервера. Перед обновлением сохраните резервную копию. Ссылки подписок и архивы могут содержать секреты.

Удаление и восстановление выполняйте по подробной инструкции проекта; универсальную непроверенную команду здесь не приводим.

[Подробная инструкция](GUIDE.ru.md) · [Releases](https://github.com/dagmagnat/Nexus-Panel/releases)
