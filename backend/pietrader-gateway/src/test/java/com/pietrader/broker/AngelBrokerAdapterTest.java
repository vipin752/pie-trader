package com.pietrader.broker;

import com.pietrader.broker.angel.AngelAuthService;
import com.pietrader.broker.angel.AngelSymbolMapper;
import com.pietrader.broker.impl.AngelBrokerAdapter;
import com.pietrader.broker.model.OrderRequest;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.*;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.jsonPath;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

class AngelBrokerAdapterTest {

    @ParameterizedTest
    @ValueSource(strings = {"UP", "DOWN", "BUY", "BUY_CE", "BUY_PE"})
    void entering_always_buys_and_leaving_always_sells(String direction) {
        var symbols = mock(AngelSymbolMapper.class);
        when(symbols.findOption(any(), any(), any())).thenReturn(Map.of("tradingsymbol", "X", "symboltoken", "1"));
        var http = new RestTemplate();
        var adapter = new AngelBrokerAdapter(mock(AngelAuthService.class), symbols, http);
        ReflectionTestUtils.setField(adapter, "baseUrl", "http://angel");
        var angel = MockRestServiceServer.bindTo(http).build();
        for (String side : new String[]{"BUY", "SELL"}) {
            angel.expect(jsonPath("$.transactiontype").value(side))
                .andRespond(withSuccess("{\"status\":true,\"data\":{\"orderid\":\"7\"}}", MediaType.APPLICATION_JSON));
        }
        assertThat(adapter.placeOrder(OrderRequest.builder().symbol("NIFTY").strike("23000 PE").direction(direction).quantity(390).build())
            .getStatus()).isEqualTo("SUCCESS");
        assertThat(adapter.squareOff("NIFTY", "23000 PE", 390).getOrderId()).isEqualTo("7");
        angel.verify();
    }
}
