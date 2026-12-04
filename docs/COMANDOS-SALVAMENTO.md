# Comandos de salvamento

## `.save`

Responda à mensagem que quer guardar e envie `.save`. O bot copia a mensagem para a conversa privada do próprio número conectado.

O comando copia texto e legendas. Também baixa e reenvia fotos, vídeos, áudios, figurinhas e documentos. Se a mensagem tiver um tipo que o bot não reconhece como mídia comum, ele tenta encaminhar o conteúdo original.

## `.vv`

Responda à foto, vídeo ou áudio de visualização única com `.vv`. A mídia é reenviada como uma mensagem normal na conversa atual. Para recebê-la no privado do número do bot, use `.vv me`.

O bot precisa estar conectado quando a mídia view-once chega. Ao recebê-la, tenta baixá-la para um cache temporário em memória; não a encaminha automaticamente. Se o arquivo já expirou ou o bot estava desconectado, o comando pode não conseguir recuperá-lo.

## Limites e armazenamento

O cache tem teto de 32 MB no total e guarda no máximo 40 mídias por até 24 horas. Como o bot limita downloads a 16 MB por arquivo, arquivos maiores que esse limite não podem ser salvos por `.vv`. O cache não é gravado em disco e é apagado quando o processo reinicia. A mídia também pode sair antes por falta de espaço no cache.

## Testes

Execute `npm run check` para validar os tipos e rodar os testes do projeto. Os testes específicos desses comandos ficam em `test/saved-messages.test.ts` e `test/commands.test.ts`.
